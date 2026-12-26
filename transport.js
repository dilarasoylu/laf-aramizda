/* ==========================================================================
   Laf Aramızda — Hybrid Room Transport (Local LAN Relay OR Encrypted MQTT-WSS)
   ========================================================================== */

(function (global) {
  "use strict";

  const MQTT_BROKERS = [
    { name: "EMQX", url: "wss://broker.emqx.io:8084/mqtt" },
    { name: "HiveMQ", url: "wss://broker.hivemq.com:8884/mqtt" },
  ];

  function uid(prefix) {
    return (prefix || "m") + "_" + Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
  }

  async function detectLocalRelay() {
    if (location.protocol !== "http:" && location.protocol !== "https:") return false;
    try {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 1100);
      const res = await fetch("./api/health", { signal: ctrl.signal, cache: "no-store" });
      clearTimeout(timer);
      if (!res.ok) return false;
      const data = await res.json();
      return Boolean(data && data.ok && data.mode === "local-relay");
    } catch (_err) {
      return false;
    }
  }

  class RoomTransport {
    constructor({ roomCode, clientId, onMessage, onStatus }) {
      this.roomCode = global.LafCrypto.normalizeRoomCode(roomCode);
      this.clientId = clientId || uid("c");
      this.onMessage = onMessage || (() => {});
      this.onStatus = onStatus || (() => {});

      const { topicId } = global.LafCrypto.deriveKeys(this.roomCode);
      this.topicId = topicId;
      this.eventsTopic = `laf-aramizda/v1/${topicId}/ev`;
      this.stateTopic = `laf-aramizda/v1/${topicId}/state`;

      this.seenIds = new Set();
      this.closed = false;
      this.mode = null; // "local" | "mqtt"
      this.mqttClient = null;
      this.brokerIdx = 0;
      this.pollSeq = 0;
      this.pollAbort = null;
      this.connected = false;
    }

    async connect() {
      this.onStatus("connecting", "Bağlanıyor...");
      const hasLocal = await detectLocalRelay();
      if (this.closed) return;

      if (hasLocal) {
        this.mode = "local";
        this.connected = true;
        this.onStatus("connected", "Yerel Wi-Fi");
        this._startLocalPoll();
        return;
      }

      this.mode = "mqtt";
      this._connectMqtt(0);
    }

    _connectMqtt(idx) {
      if (this.closed) return;
      if (typeof global.mqtt === "undefined") {
        this.onStatus("error", "Bağlantı kütüphanesi yüklenemedi");
        return;
      }

      this.brokerIdx = idx % MQTT_BROKERS.length;
      const broker = MQTT_BROKERS[this.brokerIdx];
      this.onStatus("connecting", "Bağlanıyor...");

      if (this.mqttClient) {
        try {
          this.mqttClient.end(true);
        } catch (_e) {}
      }

      let switched = false;
      const failoverTimer = setTimeout(() => {
        if (!this.connected && !this.closed && !switched) {
          switched = true;
          this._connectMqtt(this.brokerIdx + 1);
        }
      }, 7500);

      const client = global.mqtt.connect(broker.url, {
        clientId: `laf_${this.clientId}_${Math.random().toString(16).slice(2, 6)}`,
        clean: true,
        connectTimeout: 7000,
        reconnectPeriod: 2000,
        keepalive: 25,
      });

      this.mqttClient = client;

      client.on("connect", () => {
        clearTimeout(failoverTimer);
        if (this.closed) return;
        this.connected = true;
        client.subscribe([this.eventsTopic, this.stateTopic], { qos: 0 }, (err) => {
          if (err) {
            this.onStatus("error", "Odaya abone olunamadı");
            return;
          }
          this.onStatus("connected", "Bağlı · Şifreli");
        });
      });

      client.on("message", (_topic, payload) => {
        if (this.closed) return;
        const raw = payload ? payload.toString() : "";
        const env = global.LafCrypto.decryptJSON(this.roomCode, raw);
        if (!env || !env.id) return;
        this._deliver(env);
      });

      client.on("reconnect", () => {
        if (this.closed) return;
        this.connected = false;
        this.onStatus("connecting", "Yeniden bağlanıyor...");
      });

      client.on("offline", () => {
        if (this.closed) return;
        this.connected = false;
        this.onStatus("connecting", "Bağlantı bekleniyor...");
      });

      client.on("error", () => {
        if (this.closed) return;
        if (!this.connected && !switched) {
          clearTimeout(failoverTimer);
          switched = true;
          this._connectMqtt(this.brokerIdx + 1);
        }
      });
    }

    async _startLocalPoll() {
      while (!this.closed) {
        try {
          this.pollAbort = new AbortController();
          const res = await fetch(
            `./api/room/${encodeURIComponent(this.topicId)}?since=${this.pollSeq}`,
            { signal: this.pollAbort.signal, cache: "no-store" }
          );
          if (!res.ok) {
            await new Promise((r) => setTimeout(r, 900));
            continue;
          }
          const data = await res.json();
          if (typeof data.seq === "number") this.pollSeq = data.seq;
          if (Array.isArray(data.messages)) {
            for (const token of data.messages) {
              const env = global.LafCrypto.decryptJSON(this.roomCode, token);
              if (env && env.id) this._deliver(env);
            }
          }
          if (!this.connected) {
            this.connected = true;
            this.onStatus("connected", "Yerel Wi-Fi");
          }
        } catch (_err) {
          if (this.closed) break;
          this.connected = false;
          this.onStatus("connecting", "Yerel sunucu bekleniyor...");
          await new Promise((r) => setTimeout(r, 1000));
        }
      }
    }

    _deliver(env) {
      if (this.seenIds.has(env.id)) return;
      this.seenIds.add(env.id);
      if (this.seenIds.size > 400) {
        const first = this.seenIds.values().next().value;
        this.seenIds.delete(first);
      }
      if (env.senderId === this.clientId) return;
      this.onMessage(env);
    }

    send(type, data, opts) {
      const options = opts || {};
      const env = {
        id: uid("msg"),
        senderId: this.clientId,
        roomCode: this.roomCode,
        type,
        data: data || {},
        ts: Date.now(),
      };
      const token = global.LafCrypto.encryptJSON(this.roomCode, env);

      if (this.mode === "local") {
        fetch(`./api/room/${encodeURIComponent(this.topicId)}`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            token,
            retainState: Boolean(options.retainState),
          }),
        }).catch(() => {});
        return env.id;
      }

      if (this.mqttClient && this.connected) {
        const topic = options.retainState ? this.stateTopic : this.eventsTopic;
        this.mqttClient.publish(topic, token, {
          qos: 0,
          retain: Boolean(options.retainState),
        });
      }
      return env.id;
    }

    close() {
      this.closed = true;
      this.connected = false;
      if (this.pollAbort) {
        try {
          this.pollAbort.abort();
        } catch (_e) {}
      }
      if (this.mqttClient) {
        try {
          this.mqttClient.end(true);
        } catch (_e) {}
        this.mqttClient = null;
      }
    }
  }

  global.LafTransport = {
    RoomTransport,
    uid,
  };
})(window);
