// query-string 7 requires CommonJS while the fixed upstream decoder is ESM.
module.exports = require('patched-url-decoder').default;
