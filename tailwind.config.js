// Paleta y tipografías de NetM para Tailwind. El CSS se genera con `npm run build:css` y se guarda en
// css/tailwind.css, que es el que cargan las páginas: hay que volver a generarlo tras añadir clases nuevas.
module.exports = {
  content: ['./*.html', './js/**/*.js'],
  theme: {
    extend: {
      colors: {
        ink: '#050d1c',
        ice: '#e6f4f6',
        mute: '#a9bcc7',
        faint: '#8398a6',
        aqua: '#63e6d9',
        violet: '#a97bff',
        brand: '#3b5bff',
        brandsoft: '#7d90ff'
      },
      fontFamily: {
        display: ['"Playfair Display"', 'Georgia', 'serif'],
        sans: ['"Instrument Sans"', 'system-ui', 'sans-serif'],
        mono: ['"DM Mono"', 'ui-monospace', 'monospace']
      }
    }
  }
};
