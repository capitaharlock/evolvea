// Web Bluetooth Heart Rate. Funciona en Bluefy (iOS), Chrome desktop, Chrome Android.
// NO funciona en Safari iOS (Apple no soporta Web Bluetooth).
// Para Garmin: en el reloj, mantén Up → Broadcast Heart Rate → ON.

const HR_SERVICE = 0x180D;          // Heart Rate Service
const HR_CHARACTERISTIC = 0x2A37;   // Heart Rate Measurement

// Parser del valor según spec Bluetooth GATT
// byte 0: flags. bit 0 = formato (0 = uint8, 1 = uint16)
function parseHr(dataView) {
  const flags = dataView.getUint8(0);
  const is16 = (flags & 0x01) === 1;
  if (is16) return dataView.getUint16(1, /*littleEndian*/ true);
  return dataView.getUint8(1);
}

class BleHrClient {
  constructor() {
    this.device = null;
    this.characteristic = null;
    this.connected = false;
    this.deviceName = null;
    this._onBpm = null;
    this._onDisconnect = null;
  }

  isSupported() {
    return !!(navigator.bluetooth && typeof navigator.bluetooth.requestDevice === 'function');
  }

  async connect({ onBpm, onDisconnect, acceptAll = false } = {}) {
    if (!this.isSupported()) throw new Error('Web Bluetooth no disponible. Abre desde Bluefy app.');
    this._onBpm = onBpm || null;
    this._onDisconnect = onDisconnect || null;

    let device;
    try {
      // Filtro permisivo por defecto: HR service + namePrefix de relojes Garmin populares
      const opts = acceptAll
        ? { acceptAllDevices: true, optionalServices: [HR_SERVICE] }
        : {
            filters: [
              { services: [HR_SERVICE] },
              { namePrefix: 'vivo' },
              { namePrefix: 'Garmin' },
              { namePrefix: 'Forerunner' },
              { namePrefix: 'Fenix' },
              { namePrefix: 'Edge' },
              { namePrefix: 'Polar' },
              { namePrefix: 'Wahoo' },
            ],
            optionalServices: [HR_SERVICE],
          };
      device = await navigator.bluetooth.requestDevice(opts);
    } catch (e) {
      const msg = (e && (e.message || e.name || String(e))) || 'cancelado';
      const err = new Error(msg);
      err.name = e?.name || 'BleRequestError';
      err.original = e;
      throw err;
    }
    device.addEventListener('gattserverdisconnected', () => this._onDisconnected());
    this.device = device;
    this.deviceName = device.name || 'Sensor HR';

    let server, service, ch;
    try {
      server = await device.gatt.connect();
      service = await server.getPrimaryService(HR_SERVICE);
      ch = await service.getCharacteristic(HR_CHARACTERISTIC);
    } catch (e) {
      const msg = (e && (e.message || e.name || String(e))) || 'no soporta HR';
      throw new Error(`El dispositivo no expone Heart Rate Service · ${msg}`);
    }
    ch.addEventListener('characteristicvaluechanged', (e) => {
      try {
        const bpm = parseHr(e.target.value);
        if (bpm > 0 && bpm < 250) this._onBpm?.(bpm);
      } catch {}
    });
    await ch.startNotifications();
    this.characteristic = ch;
    this.connected = true;
    return { name: this.deviceName };
  }

  _onDisconnected() {
    this.connected = false;
    this.characteristic = null;
    this._onDisconnect?.();
  }

  async disconnect() {
    try {
      if (this.characteristic) await this.characteristic.stopNotifications().catch(() => {});
    } catch {}
    try {
      if (this.device?.gatt?.connected) this.device.gatt.disconnect();
    } catch {}
    this.connected = false;
    this.characteristic = null;
    this.device = null;
    this.deviceName = null;
  }
}

export const bleHr = new BleHrClient();
