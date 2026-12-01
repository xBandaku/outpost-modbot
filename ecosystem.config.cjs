// pm2 settings for the Outpost moderation bot.
// Start:   pm2 start ecosystem.config.cjs
// Logs:    pm2 logs modbot
// Restart: pm2 restart modbot   (after changing config.json or .env)
module.exports = {
  apps: [
    {
      name: 'modbot',
      script: 'src/index.js',
      cwd: __dirname,
      node_args: '--env-file=.env',
      autorestart: true,
      // Wait a bit between crash restarts so a bad token doesn't spin in a tight loop.
      restart_delay: 5000,
      max_restarts: 20,
      // Windows can't deliver SIGINT to the bot, so pm2 sends a 'shutdown' message for a clean stop.
      shutdown_with_message: true,
      kill_timeout: 5000,
      out_file: 'logs/out.log',
      error_file: 'logs/error.log',
      time: true,
    },
  ],
};
