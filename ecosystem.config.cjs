module.exports = {
  apps: [
    {
      name: 'noobify',
      script: 'src/index.js',
      exec_mode: 'fork',
      instances: 1,
      autorestart: true,
      watch: false,
      node_args: '--no-warnings --max-old-space-size=320',
      max_memory_restart: '380M',
      env: {
        NODE_ENV: 'production',
        PORT: 3080,
      },
      error_file: './logs/err.log',
      out_file: './logs/out.log',
      time: true,
    },
  ],
};
