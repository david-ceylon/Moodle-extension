// Minimal replacements for Android's background JavaScript engine (QuickJS),
// which has neither URLSearchParams nor URL. Only what MoodleClient needs is implemented.
if (typeof globalThis.URLSearchParams === 'undefined') {
  globalThis.URLSearchParams = function URLSearchParams() { this._p = []; };
  globalThis.URLSearchParams.prototype.append = function (k, v) { this._p.push([String(k), String(v)]); };
  globalThis.URLSearchParams.prototype.toString = function () {
    return this._p.map(function (kv) { return encodeURIComponent(kv[0]) + '=' + encodeURIComponent(kv[1]); }).join('&');
  };
}
