import net from 'node:net';
import tls from 'node:tls';
import http from 'node:http';
import https from 'node:https';
import zlib from 'node:zlib';
import { PassThrough } from 'node:stream';
import { getActiveProxyUrl } from './cookieKeeper.js';

function parseProxyEndpoint(proxyUrl) {
  try {
    const u = new URL(proxyUrl);
    return {
      host: u.hostname || '127.0.0.1',
      port: Number(u.port || 40000),
    };
  } catch {
    return { host: '127.0.0.1', port: 40000 };
  }
}

/**
 * Performs a clean SOCKS5h (remote DNS) CONNECT handshake on a raw TCP socket.
 * Properly parses variable-length BND.ADDR for IPv4 (0x01), Domain (0x03), and IPv6 (0x04).
 */
function openSocks5Tunnel(proxyHost, proxyPort, targetHost, targetPort, timeoutMs = 4500) {
  return new Promise((resolve, reject) => {
    const sock = net.createConnection({ host: proxyHost, port: proxyPort });
    let settled = false;
    let stage = 'greeting';
    let buf = Buffer.alloc(0);

    const fail = (err) => {
      if (settled) return;
      settled = true;
      sock.removeAllListeners();
      sock.destroy();
      reject(err instanceof Error ? err : new Error(String(err)));
    };

    const succeed = (leftover) => {
      if (settled) return;
      settled = true;
      sock.setTimeout(0);
      sock.removeListener('data', onData);
      sock.removeListener('error', onError);
      sock.removeListener('close', onClose);
      sock.removeListener('timeout', onTimeout);
      if (leftover && leftover.length > 0) {
        sock.unshift(leftover);
      }
      resolve(sock);
    };

    const onError = (err) => fail(err);
    const onClose = () => fail(new Error('SOCKS5 tunnel closed during handshake'));
    const onTimeout = () => fail(new Error('SOCKS5 tunnel handshake timed out'));

    const onData = (chunk) => {
      buf = buf.length > 0 ? Buffer.concat([buf, chunk]) : chunk;

      if (stage === 'greeting') {
        if (buf.length < 2) return;
        if (buf[0] !== 0x05 || buf[1] !== 0x00) {
          return fail(new Error(`SOCKS5 auth rejected (0x${buf[0].toString(16)} 0x${buf[1].toString(16)})`));
        }
        buf = buf.subarray(2);
        stage = 'connect';
        const hostBuf = Buffer.from(targetHost, 'utf8');
        if (hostBuf.length > 255) {
          return fail(new Error('Target hostname exceeds 255 bytes'));
        }
        const req = Buffer.allocUnsafe(7 + hostBuf.length);
        req[0] = 0x05; // VER
        req[1] = 0x01; // CMD=CONNECT
        req[2] = 0x00; // RSV
        req[3] = 0x03; // ATYP=DOMAINNAME (SOCKS5h remote DNS)
        req[4] = hostBuf.length;
        hostBuf.copy(req, 5);
        req.writeUInt16BE(targetPort, 5 + hostBuf.length);
        sock.write(req);
      }

      if (stage === 'connect') {
        if (buf.length < 4) return;
        if (buf[0] !== 0x05 || buf[1] !== 0x00) {
          return fail(new Error(`SOCKS5 CONNECT failed (reply=0x${buf[1].toString(16)})`));
        }
        const atyp = buf[3];
        let needed = 0;
        if (atyp === 0x01) {
          needed = 4 + 4 + 2; // IPv4 + port
        } else if (atyp === 0x03) {
          if (buf.length < 5) return;
          needed = 4 + 1 + buf[4] + 2; // len byte + domain + port
        } else if (atyp === 0x04) {
          needed = 4 + 16 + 2; // IPv6 + port
        } else {
          return fail(new Error(`Unsupported SOCKS5 ATYP 0x${atyp.toString(16)}`));
        }
        if (buf.length < needed) return;
        const leftover = buf.subarray(needed);
        succeed(leftover);
      }
    };

    sock.setTimeout(timeoutMs, onTimeout);
    sock.on('error', onError);
    sock.on('close', onClose);
    sock.on('data', onData);
    sock.once('connect', () => {
      sock.write(Buffer.from([0x05, 0x01, 0x00]));
    });
  });
}

/**
 * Persistent keep-alive HTTPS Agent that tunnels TLS over Cloudflare WARP SOCKS5h (127.0.0.1:40000).
 * Keeps sockets to www.youtube.com & googlevideo.com open across requests (~0ms handshake on reuse!).
 */
class Socks5HttpsAgent extends https.Agent {
  constructor(proxyUrl, options = {}) {
    super({
      keepAlive: true,
      maxSockets: 16,
      maxFreeSockets: 6,
      keepAliveMsecs: 15000,
      ...options,
    });
    const ep = parseProxyEndpoint(proxyUrl);
    this.proxyHost = ep.host;
    this.proxyPort = ep.port;
    this.proxyUrl = proxyUrl;
  }

  createConnection(options, callback) {
    const targetHost = options.servername || options.host || options.hostname;
    const targetPort = Number(options.port || 443);

    openSocks5Tunnel(this.proxyHost, this.proxyPort, targetHost, targetPort, 4500)
      .then((rawSocket) => {
        const tlsSocket = tls.connect({
          socket: rawSocket,
          servername: net.isIP(targetHost) ? undefined : targetHost,
          rejectUnauthorized: false,
        });
        tlsSocket.once('secureConnect', () => {
          callback(null, tlsSocket);
        });
        tlsSocket.once('error', (err) => {
          rawSocket.destroy();
          callback(err);
        });
      })
      .catch((err) => callback(err));
  }
}

let cachedAgent = null;
let cachedAgentProxyUrl = null;

function getSharedWarpAgent(proxyUrl) {
  if (!proxyUrl) return null;
  if (cachedAgent && cachedAgentProxyUrl === proxyUrl) {
    return cachedAgent;
  }
  if (cachedAgent) {
    try {
      cachedAgent.destroy();
    } catch {
      // ignore
    }
  }
  cachedAgent = new Socks5HttpsAgent(proxyUrl);
  cachedAgentProxyUrl = proxyUrl;
  return cachedAgent;
}

function isLoopbackHost(hostname) {
  const h = String(hostname || '').toLowerCase();
  return h === '127.0.0.1' || h === 'localhost' || h === '::1' || h === '[::1]';
}

function decompressBody(buffer, contentEncoding) {
  const enc = String(contentEncoding || '').toLowerCase().trim();
  if (!buffer || buffer.length === 0 || !enc || enc === 'identity') return buffer;
  try {
    if (enc.includes('gzip')) return zlib.gunzipSync(buffer);
    if (enc.includes('br')) return zlib.brotliDecompressSync(buffer);
    if (enc.includes('deflate')) return zlib.inflateSync(buffer);
  } catch {
    // return raw buffer if server lied about encoding
  }
  return buffer;
}

/**
 * Web-standard fetch() implementation routed through the persistent keep-alive WARP SOCKS5h agent.
 * Drop-in compatible with youtubei.js Innertube({ fetch: warpFetch }).
 */
export async function warpFetch(input, init = {}) {
  const urlStr = typeof input === 'string' ? input : input?.url || String(input);
  let parsedUrl;
  try {
    parsedUrl = new URL(urlStr);
  } catch {
    return globalThis.fetch(input, init);
  }

  const proxyUrl = getActiveProxyUrl();
  if (!proxyUrl || parsedUrl.protocol !== 'https:' || isLoopbackHost(parsedUrl.hostname)) {
    return globalThis.fetch(input, init);
  }

  const method = String(init.method || (typeof input === 'object' && input?.method) || 'GET').toUpperCase();
  const headersObj = {};
  const srcHeaders = new Headers(
    init.headers || (typeof input === 'object' && input?.headers ? input.headers : undefined)
  );
  for (const [k, v] of srcHeaders.entries()) {
    const lk = k.toLowerCase();
    if (lk === 'host' || lk === 'content-length') continue;
    headersObj[k] = v;
  }
  if (!headersObj['accept-encoding'] && !headersObj['Accept-Encoding']) {
    headersObj['Accept-Encoding'] = 'gzip, deflate, br';
  }

  let bodyBuf = null;
  if (init.body !== undefined && init.body !== null) {
    if (Buffer.isBuffer(init.body)) {
      bodyBuf = init.body;
    } else if (typeof init.body === 'string') {
      bodyBuf = Buffer.from(init.body, 'utf8');
    } else {
      bodyBuf = Buffer.from(await new Response(init.body).arrayBuffer());
    }
  } else if (typeof input === 'object' && input?.body && method !== 'GET' && method !== 'HEAD') {
    bodyBuf = Buffer.from(await input.arrayBuffer());
  }

  if (bodyBuf) {
    headersObj['Content-Length'] = String(bodyBuf.length);
  }

  const agent = getSharedWarpAgent(proxyUrl);

  const performRequest = (targetUrl, reqMethod, reqBody, redirectsLeft) =>
    new Promise((resolve, reject) => {
      const u = new URL(targetUrl);
      const req = https.request(
        {
          protocol: u.protocol,
          hostname: u.hostname,
          port: u.port || 443,
          path: `${u.pathname}${u.search}`,
          method: reqMethod,
          headers: headersObj,
          agent,
          timeout: 12000,
        },
        (res) => {
          const status = res.statusCode || 200;
          const loc = res.headers.location;
          if (loc && [301, 302, 303, 307, 308].includes(status) && redirectsLeft > 0) {
            res.resume();
            const nextUrl = new URL(loc, targetUrl).toString();
            const nextMethod = status === 303 ? 'GET' : reqMethod;
            const nextBody = status === 303 ? null : reqBody;
            performRequest(nextUrl, nextMethod, nextBody, redirectsLeft - 1)
              .then(resolve)
              .catch(reject);
            return;
          }

          const chunks = [];
          res.on('data', (c) => chunks.push(c));
          res.on('error', reject);
          res.on('end', () => {
            const rawBuf = Buffer.concat(chunks);
            const decoded = decompressBody(rawBuf, res.headers['content-encoding']);
            const respHeaders = new Headers();
            for (const [hk, hv] of Object.entries(res.headers)) {
              const lhk = hk.toLowerCase();
              if (lhk === 'content-encoding' || lhk === 'content-length' || lhk === 'transfer-encoding') {
                continue;
              }
              if (Array.isArray(hv)) {
                for (const item of hv) respHeaders.append(hk, item);
              } else if (hv !== undefined) {
                respHeaders.set(hk, String(hv));
              }
            }
            const responseBody = status === 204 || status === 304 ? null : decoded;
            resolve(new Response(responseBody, { status, headers: respHeaders }));
          });
        }
      );

      if (init.signal) {
        if (init.signal.aborted) {
          req.destroy(init.signal.reason || new Error('Aborted'));
          return;
        }
        const onAbort = () => req.destroy(init.signal.reason || new Error('Aborted'));
        init.signal.addEventListener('abort', onAbort, { once: true });
        req.once('close', () => init.signal.removeEventListener('abort', onAbort));
      }

      req.on('timeout', () => {
        req.destroy(new Error(`WARP HTTPS fetch timed out (${u.hostname})`));
      });
      req.on('error', reject);

      if (reqBody) req.write(reqBody);
      req.end();
    });

  return performRequest(urlStr, method, bodyBuf, 4);
}

/**
 * Opens a streaming media download over the keep-alive WARP SOCKS5h agent (with redirect following,
 * preflight first-byte confirmation, backpressure control, and automatic Range reconnect if TCP drops mid-song).
 */
export function openWarpMediaStream(
  mediaUrl,
  { headers = {}, preflightMs = 6500, useProxy = true } = {}
) {
  return new Promise((resolve) => {
    const proxyUrl = useProxy ? getActiveProxyUrl() : null;
    const agent = proxyUrl ? getSharedWarpAgent(proxyUrl) : undefined;
    const pass = new PassThrough({ highWaterMark: 262144 });

    let settled = false;
    let stopped = false;
    let activeReq = null;
    let activeRes = null;
    let expectedBytes = 0;
    let receivedBytes = 0;
    let resumeAttempts = 0;
    let finalMediaUrl = mediaUrl;

    const cleanup = () => {
      if (stopped) return;
      stopped = true;
      clearTimeout(preflightTimer);
      if (activeReq) {
        try {
          activeReq.destroy();
        } catch {
          // ignore
        }
        activeReq = null;
      }
      if (activeRes) {
        try {
          activeRes.destroy();
        } catch {
          // ignore
        }
        activeRes = null;
      }
      if (!pass.destroyed) {
        pass.destroy();
      }
    };

    const failPreflight = (errMsg) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve({ ok: false, error: errMsg });
    };

    const preflightTimer = setTimeout(() => {
      failPreflight(`WARP media stream timed out after ${preflightMs}ms`);
    }, preflightMs);

    const requestStream = (targetUrl, rangeStart = 0, redirectsLeft = 5) => {
      if (stopped) return;
      let u;
      try {
        u = new URL(targetUrl);
      } catch (err) {
        failPreflight(`Invalid media URL: ${err.message}`);
        return;
      }

      const mod = u.protocol === 'http:' ? http : https;
      const reqHeaders = {
        'User-Agent': 'Mozilla/5.0 (iPad; CPU OS 16_7_10 like Mac OS X) AppleWebKit/605.1.15',
        Accept: '*/*',
        ...headers,
      };
      if (rangeStart > 0) {
        reqHeaders.Range = `bytes=${rangeStart}-`;
      }

      const req = mod.request(
        {
          protocol: u.protocol,
          hostname: u.hostname,
          port: u.port || (u.protocol === 'http:' ? 80 : 443),
          path: `${u.pathname}${u.search}`,
          method: 'GET',
          headers: reqHeaders,
          agent: u.protocol === 'https:' ? agent : undefined,
          timeout: 15000,
        },
        (res) => {
          if (stopped) {
            res.destroy();
            return;
          }

          const status = res.statusCode || 0;
          const loc = res.headers.location;
          if (loc && [301, 302, 303, 307, 308].includes(status) && redirectsLeft > 0) {
            res.resume();
            const nextUrl = new URL(loc, targetUrl).toString();
            finalMediaUrl = nextUrl;
            requestStream(nextUrl, rangeStart, redirectsLeft - 1);
            return;
          }

          if (status < 200 || status >= 300) {
            res.resume();
            if (!settled) {
              failPreflight(`HTTP ${status} from media CDN`);
            } else if (!pass.writableEnded && !pass.destroyed) {
              pass.end();
            }
            return;
          }

          activeRes = res;
          if (rangeStart === 0) {
            const cl = Number(res.headers['content-length'] || 0);
            if (cl > 0) expectedBytes = cl;
          }

          res.on('data', (chunk) => {
            if (stopped || pass.destroyed || !chunk || chunk.length === 0) return;
            receivedBytes += chunk.length;

            if (!settled) {
              settled = true;
              clearTimeout(preflightTimer);
              pass.once('close', cleanup);
              resolve({ ok: true, stream: pass, cleanup, proxyUsed: Boolean(agent) });
            }

            const ok = pass.write(chunk);
            if (!ok) {
              res.pause();
              pass.once('drain', () => {
                if (!stopped && activeRes === res && !res.destroyed) {
                  res.resume();
                }
              });
            }
          });

          res.on('end', () => {
            if (stopped || pass.destroyed) return;
            if (!settled) {
              failPreflight('Media stream ended with 0 bytes');
              return;
            }
            if (expectedBytes > 0 && receivedBytes < expectedBytes && resumeAttempts < 2) {
              resumeAttempts += 1;
              requestStream(finalMediaUrl, receivedBytes, 3);
              return;
            }
            if (!pass.writableEnded) {
              pass.end();
            }
          });

          res.on('error', (err) => {
            if (stopped) return;
            if (!settled) {
              failPreflight(err.message);
            } else if (expectedBytes > 0 && receivedBytes < expectedBytes && resumeAttempts < 2) {
              resumeAttempts += 1;
              requestStream(finalMediaUrl, receivedBytes, 3);
            } else if (!pass.writableEnded && !pass.destroyed) {
              pass.end();
            }
          });
        }
      );

      activeReq = req;
      req.on('timeout', () => {
        req.destroy(new Error('Media socket timed out'));
      });
      req.on('error', (err) => {
        if (stopped) return;
        if (!settled) {
          failPreflight(err.message);
        } else if (expectedBytes > 0 && receivedBytes < expectedBytes && resumeAttempts < 2) {
          resumeAttempts += 1;
          requestStream(finalMediaUrl, receivedBytes, 3);
        } else if (!pass.writableEnded && !pass.destroyed) {
          pass.end();
        }
      });
      req.end();
    };

    requestStream(mediaUrl, 0, 5);
  });
}
