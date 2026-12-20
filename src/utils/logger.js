'use strict';

function stamp() {
  return new Date().toISOString();
}

function format(level, args) {
  return [`[${stamp()}] [${level}]`, ...args];
}

module.exports = {
  info: (...args) => console.log(...format('INFO', args)),
  warn: (...args) => console.warn(...format('WARN', args)),
  error: (...args) => console.error(...format('ERROR', args)),
  debug: (...args) => {
    if (process.env.NODE_ENV !== 'production') console.debug(...format('DEBUG', args));
  },
};
