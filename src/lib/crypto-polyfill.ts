// Zero-dependency polyfill for crypto.randomUUID() in non-HTTPS HTTP origins (e.g. http://<VPS-IP>)
if (typeof globalThis !== "undefined") {
  const c = globalThis.crypto;
  if (c && typeof c.randomUUID !== "function") {
    const fallbackRandomUuid = (): `${string}-${string}-${string}-${string}-${string}` => {
      const bytes = new Uint8Array(16);
      if (typeof c.getRandomValues === "function") {
        c.getRandomValues(bytes);
      } else {
        for (let i = 0; i < 16; i++) bytes[i] = Math.floor(Math.random() * 256);
      }
      bytes[6] = (bytes[6] & 0x0f) | 0x40;
      bytes[8] = (bytes[8] & 0x3f) | 0x80;
      const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
      return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}` as `${string}-${string}-${string}-${string}-${string}`;
    };
    try {
      Object.defineProperty(c, "randomUUID", { value: fallbackRandomUuid, configurable: true });
    } catch {
      try {
        if (typeof Crypto !== "undefined" && Crypto.prototype) {
          Object.defineProperty(Crypto.prototype, "randomUUID", {
            value: fallbackRandomUuid,
            configurable: true,
          });
        }
      } catch {
        // ignore
      }
    }
  }
}

export {};
