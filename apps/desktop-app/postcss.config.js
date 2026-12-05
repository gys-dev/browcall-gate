const { join } = require('path');

module.exports = {
  plugins: {
    tailwindcss: {
      config: join(__dirname, 'tailwind.config.js'),
    },
    autoprefixer: {
      overrideBrowserslist: ['last 2 Chrome versions', 'last 2 Electron versions'],
    },
  },
};
