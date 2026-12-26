/* ==========================================================================
   Laf Aramızda — Portable Pure-JS E2E Room Encryption (SHA-256 CTR + HMAC)
   Works identically across HTTPS, HTTP LAN, and file:// origins.
   ========================================================================== */

(function (global) {
  "use strict";

  const K = new Uint32Array([
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
  ]);

  const encoder = new TextEncoder();
  const decoder = new TextDecoder();

  function sha256(bytes) {
    const len = bytes.length;
    const bitLen = len * 8;
    const paddedLen = Math.ceil((len + 9) / 64) * 64;
    const padded = new Uint8Array(paddedLen);
    padded.set(bytes);
    padded[len] = 0x80;

    const view = new DataView(padded.buffer);
    view.setUint32(paddedLen - 8, Math.floor(bitLen / 0x100000000), false);
    view.setUint32(paddedLen - 4, bitLen >>> 0, false);

    let h0 = 0x6a09e667;
    let h1 = 0xbb67ae85;
    let h2 = 0x3c6ef372;
    let h3 = 0xa54ff53a;
    let h4 = 0x510e527f;
    let h5 = 0x9b05688c;
    let h6 = 0x1f83d9ab;
    let h7 = 0x5be0cd19;

    const w = new Uint32Array(64);

    for (let offset = 0; offset < paddedLen; offset += 64) {
      for (let i = 0; i < 16; i++) {
        w[i] = view.getUint32(offset + i * 4, false);
      }
      for (let i = 16; i < 64; i++) {
        const s0 = ((w[i - 15] >>> 7) | (w[i - 15] << 25)) ^ ((w[i - 15] >>> 18) | (w[i - 15] << 14)) ^ (w[i - 15] >>> 3);
        const s1 = ((w[i - 2] >>> 17) | (w[i - 2] << 15)) ^ ((w[i - 2] >>> 19) | (w[i - 2] << 13)) ^ (w[i - 2] >>> 10);
        w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
      }

      let a = h0, b = h1, c = h2, d = h3, e = h4, f = h5, g = h6, h = h7;

      for (let i = 0; i < 64; i++) {
        const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
        const ch = (e & f) ^ (~e & g);
        const temp1 = (h + S1 + ch + K[i] + w[i]) >>> 0;
        const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
        const maj = (a & b) ^ (a & c) ^ (b & c);
        const temp2 = (S0 + maj) >>> 0;

        h = g;
        g = f;
        f = e;
        e = (d + temp1) >>> 0;
        d = c;
        c = b;
        b = a;
        a = (temp1 + temp2) >>> 0;
      }

      h0 = (h0 + a) >>> 0;
      h1 = (h1 + b) >>> 0;
      h2 = (h2 + c) >>> 0;
      h3 = (h3 + d) >>> 0;
      h4 = (h4 + e) >>> 0;
      h5 = (h5 + f) >>> 0;
      h6 = (h6 + g) >>> 0;
      h7 = (h7 + h) >>> 0;
    }

    const out = new Uint8Array(32);
    const ov = new DataView(out.buffer);
    ov.setUint32(0, h0, false);
    ov.setUint32(4, h1, false);
    ov.setUint32(8, h2, false);
    ov.setUint32(12, h3, false);
    ov.setUint32(16, h4, false);
    ov.setUint32(20, h5, false);
    ov.setUint32(24, h6, false);
    ov.setUint32(28, h7, false);
    return out;
  }

  function hmacSha256(key, data) {
    let k = key.length > 64 ? sha256(key) : key;
    const oPad = new Uint8Array(64);
    const iPad = new Uint8Array(64);
    oPad.fill(0x5c);
    iPad.fill(0x36);
    for (let i = 0; i < k.length; i++) {
      oPad[i] ^= k[i];
      iPad[i] ^= k[i];
    }
    const inner = new Uint8Array(64 + data.length);
    inner.set(iPad, 0);
    inner.set(data, 64);
    const innerHash = sha256(inner);

    const outer = new Uint8Array(64 + 32);
    outer.set(oPad, 0);
    outer.set(innerHash, 64);
    return sha256(outer);
  }

  function toHex(bytes) {
    let s = "";
    for (let i = 0; i < bytes.length; i++) {
      s += bytes[i].toString(16).padStart(2, "0");
    }
    return s;
  }

  function bytesToBase64(bytes) {
    let binary = "";
    const chunk = 0x8000;
    for (let i = 0; i < bytes.length; i += chunk) {
      binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
    }
    return btoa(binary);
  }

  function base64ToBytes(b64) {
    const binary = atob(b64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return bytes;
  }

  function randomBytes(n) {
    const arr = new Uint8Array(n);
    if (global.crypto && typeof global.crypto.getRandomValues === "function") {
      global.crypto.getRandomValues(arr);
    } else {
      for (let i = 0; i < n; i++) arr[i] = Math.floor(Math.random() * 256);
    }
    return arr;
  }

  function normalizeRoomCode(code) {
    return String(code || "")
      .trim()
      .toLocaleUpperCase("tr-TR")
      .replace(/İ/g, "I")
      .replace(/Ş/g, "S")
      .replace(/Ğ/g, "G")
      .replace(/Ü/g, "U")
      .replace(/Ö/g, "O")
      .replace(/Ç/g, "C")
      .replace(/[^A-Z0-9]/g, "");
  }

  function deriveKeys(roomCode) {
    const norm = normalizeRoomCode(roomCode);
    return {
      topicId: toHex(sha256(encoder.encode("laf-aramizda:topic:v1:" + norm))).slice(0, 24),
      encKey: sha256(encoder.encode("laf-aramizda:enc:v1:" + norm)),
      macKey: sha256(encoder.encode("laf-aramizda:mac:v1:" + norm)),
    };
  }

  function xorStream(encKey, nonce, data) {
    const out = new Uint8Array(data.length);
    const blockInput = new Uint8Array(32 + 16 + 4);
    blockInput.set(encKey, 0);
    blockInput.set(nonce, 32);
    const view = new DataView(blockInput.buffer);

    let offset = 0;
    let counter = 0;
    while (offset < data.length) {
      view.setUint32(48, counter++, false);
      const ks = sha256(blockInput);
      const take = Math.min(32, data.length - offset);
      for (let i = 0; i < take; i++) {
        out[offset + i] = data[offset + i] ^ ks[i];
      }
      offset += take;
    }
    return out;
  }

  function encryptJSON(roomCode, obj) {
    const { encKey, macKey } = deriveKeys(roomCode);
    const plain = encoder.encode(JSON.stringify(obj));
    const nonce = randomBytes(16);
    const cipher = xorStream(encKey, nonce, plain);

    const macInput = new Uint8Array(16 + cipher.length);
    macInput.set(nonce, 0);
    macInput.set(cipher, 16);
    const mac = hmacSha256(macKey, macInput).subarray(0, 16);

    const packed = new Uint8Array(16 + cipher.length + 16);
    packed.set(nonce, 0);
    packed.set(cipher, 16);
    packed.set(mac, 16 + cipher.length);
    return "v1." + bytesToBase64(packed);
  }

  function decryptJSON(roomCode, token) {
    try {
      if (typeof token !== "string" || !token.startsWith("v1.")) return null;
      const packed = base64ToBytes(token.slice(3));
      if (packed.length < 33) return null;

      const { encKey, macKey } = deriveKeys(roomCode);
      const nonce = packed.subarray(0, 16);
      const cipher = packed.subarray(16, packed.length - 16);
      const tag = packed.subarray(packed.length - 16);

      const macInput = packed.subarray(0, packed.length - 16);
      const expected = hmacSha256(macKey, macInput).subarray(0, 16);

      let diff = 0;
      for (let i = 0; i < 16; i++) diff |= tag[i] ^ expected[i];
      if (diff !== 0) return null;

      const plain = xorStream(encKey, nonce, cipher);
      return JSON.parse(decoder.decode(plain));
    } catch (_err) {
      return null;
    }
  }

  global.LafCrypto = {
    normalizeRoomCode,
    deriveKeys,
    encryptJSON,
    decryptJSON,
  };
})(window);
