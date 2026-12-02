// JavaScriptCore has no TextDecoder/TextEncoder. These cover the encodings openskp uses:
// utf-8 (optionally fatal), utf-16le, latin1 and ascii.
if (typeof globalThis.TextDecoder === 'undefined') {
  class TextDecoder {
    constructor(label = 'utf-8', opts = {}) {
      this.encoding = String(label).toLowerCase().replace('_', '-');
      this.fatal = !!opts.fatal;
    }
    decode(input) {
      if (input == null) return '';
      const b = input instanceof Uint8Array ? input : new Uint8Array(input.buffer ?? input, input.byteOffset ?? 0, input.byteLength);
      const e = this.encoding;
      if (e === 'utf-16le' || e === 'utf-16') {
        let s = '';
        for (let i = 0; i + 1 < b.length; i += 2) s += String.fromCharCode(b[i] | (b[i + 1] << 8));
        return s;
      }
      if (e === 'latin1' || e === 'iso-8859-1' || e === 'ascii' || e === 'us-ascii' || e === 'windows-1252') {
        let s = '';
        for (let i = 0; i < b.length; i++) s += String.fromCharCode(b[i]);
        return s;
      }
      // utf-8
      let s = '';
      let i = 0;
      if (b[0] === 0xef && b[1] === 0xbb && b[2] === 0xbf) i = 3;
      const bad = () => {
        if (this.fatal) throw new TypeError('The encoded data was not valid utf-8');
        s += '�';
      };
      while (i < b.length) {
        const c = b[i];
        if (c < 0x80) {
          s += String.fromCharCode(c);
          i++;
          continue;
        }
        let n = 0;
        let cp = 0;
        if (c >= 0xc2 && c < 0xe0) [n, cp] = [1, c & 0x1f];
        else if (c >= 0xe0 && c < 0xf0) [n, cp] = [2, c & 0x0f];
        else if (c >= 0xf0 && c < 0xf5) [n, cp] = [3, c & 0x07];
        else {
          bad();
          i++;
          continue;
        }
        if (i + n > b.length - 1) {
          bad();
          break;
        }
        let ok = true;
        for (let k = 1; k <= n; k++) {
          const cc = b[i + k];
          if (cc === undefined || (cc & 0xc0) !== 0x80) {
            ok = false;
            break;
          }
          cp = (cp << 6) | (cc & 0x3f);
        }
        if (!ok) {
          bad();
          i++;
          continue;
        }
        i += n + 1;
        if (cp > 0xffff) {
          cp -= 0x10000;
          s += String.fromCharCode(0xd800 + (cp >> 10), 0xdc00 + (cp & 0x3ff));
        } else s += String.fromCharCode(cp);
      }
      return s;
    }
  }
  globalThis.TextDecoder = TextDecoder;
}
if (typeof globalThis.TextEncoder === 'undefined') {
  globalThis.TextEncoder = class TextEncoder {
    get encoding() {
      return 'utf-8';
    }
    encode(str = '') {
      const out = [];
      for (const ch of String(str)) {
        let cp = ch.codePointAt(0);
        if (cp < 0x80) out.push(cp);
        else if (cp < 0x800) out.push(0xc0 | (cp >> 6), 0x80 | (cp & 63));
        else if (cp < 0x10000) out.push(0xe0 | (cp >> 12), 0x80 | ((cp >> 6) & 63), 0x80 | (cp & 63));
        else out.push(0xf0 | (cp >> 18), 0x80 | ((cp >> 12) & 63), 0x80 | ((cp >> 6) & 63), 0x80 | (cp & 63));
      }
      return new Uint8Array(out);
    }
  };
}
