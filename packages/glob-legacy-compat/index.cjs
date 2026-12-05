// Legacy React Native build tools use glob 7's callback API. The patched
// upstream implementation is CommonJS-compatible but exposes promise APIs.
const patched = require('patched-glob');

function stableMatches(matches, options) {
  return options?.nosort ? matches : [...matches].sort();
}

function legacyGlob(pattern, options, callback) {
  const settings = typeof options === 'function' ? {} : options;
  const done = typeof options === 'function' ? options : callback;
  if (typeof done !== 'function') throw new TypeError('glob callback function required');
  void patched.glob(pattern, settings).then(
    matches => done(null, stableMatches(matches, settings)),
    error => done(error),
  );
}

legacyGlob.sync = (pattern, options) => stableMatches(patched.globSync(pattern, options), options);
legacyGlob.hasMagic = (pattern, options) => patched.hasMagic(pattern, { ...options, magicalBraces: true });
legacyGlob.glob = legacyGlob;

module.exports = legacyGlob;
