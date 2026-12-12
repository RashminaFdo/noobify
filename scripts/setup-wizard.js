import fs from 'node:fs/promises';
import path from 'node:path';
import readline from 'node:readline/promises';
import { stdin as input, stdout as output } from 'node:process';
import { fileURLToPath } from 'node:url';
import { execSync } from 'node:child_process';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const ENV_PATH = path.join(ROOT, '.env');

const rl = readline.createInterface({ input, output });

console.log('\n🎧 ====================================================');
console.log('   NOOBIFY — Interactive Setup Wizard (Noobverse)');
console.log('=======================================================\n');

try {
  const token = (await rl.question('1. Paste your Discord Bot Token: ')).trim();
  const clientId = (await rl.question('2. Paste your Discord Application (Client) ID: ')).trim();
  const guildId =
    (await rl.question('3. Discord Server ID [Enter for Noobverse 1301383991861055498]: ')).trim() ||
    '1301383991861055498';
  const port = (await rl.question('4. Local Web Dashboard / API Port [Enter for 3080]: ')).trim() || '3080';

  if (!token || !clientId) {
    console.error('\n❌ Both DISCORD_TOKEN and DISCORD_CLIENT_ID are required.');
    process.exit(1);
  }

  const envContent = [
    `DISCORD_TOKEN=${token}`,
    `DISCORD_CLIENT_ID=${clientId}`,
    `DISCORD_GUILD_ID=${guildId}`,
    `PORT=${port}`,
    '',
  ].join('\n');

  await fs.writeFile(ENV_PATH, envContent, 'utf8');
  console.log(`\n✅ Saved credentials to ${ENV_PATH}`);

  console.log('\n🚀 Deploying slash commands to Discord...');
  execSync('npm run deploy-commands', { cwd: ROOT, stdio: 'inherit' });

  console.log('\n🔗 Invite Noobify to your server with this URL:');
  console.log(
    `   https://discord.com/oauth2/authorize?client_id=${clientId}&permissions=36703232&scope=bot%20applications.commands\n`
  );
  console.log('🎉 All set! Start Noobify anytime with: npm start\n');
} finally {
  rl.close();
}
