const cwd = '/var/www/html/wa-api.invoo.id';

module.exports = {
  apps: [
    {
      name: 'whatsapp-api',
      cwd,
      // Bun dipasang workflow deploy di folder aplikasi, bukan global.
      script: `${cwd}/.bun/bin/bun`,
      args: '--smol run src/index.ts',
      interpreter: 'none',
      instances: 1, // Wajib 1: dua proses akan berebut sesi WhatsApp yang sama
      exec_mode: 'fork',
      kill_timeout: 10000, // Beri waktu menutup koneksi WhatsApp dengan rapi
      max_memory_restart: '700M', // Di atas MAX_ENGINE_RAM_MB (500) yang dijaga aplikasi
      env: {
        NODE_ENV: 'production',
        HOST: '127.0.0.1', // Hanya bisa diakses dari server ini atau lewat Nginx
        PORT: 3100,
      },
      error_file: './logs/error.log',
      out_file: './logs/out.log',
      time: true,
    },
  ],
};
