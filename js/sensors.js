// sensors.js — 传感器采集与实时记录（GPS + 加速度计 + 陀螺仪，屏幕常亮）
import { Aligner, BumpMeter } from './analysis.js';

const hasMotion = typeof window !== 'undefined' && 'DeviceMotionEvent' in window;
const hasGeo = typeof navigator !== 'undefined' && 'geolocation' in navigator;

export function sensorSupport() {
  return {
    motion: hasMotion,
    geo: hasGeo,
    secure: typeof window !== 'undefined' && window.isSecureContext,
    wakeLock: typeof navigator !== 'undefined' && 'wakeLock' in navigator,
    // iOS 需要显式授权运动传感器
    needsPermission: typeof DeviceMotionEvent !== 'undefined' && typeof DeviceMotionEvent.requestPermission === 'function',
  };
}

export async function requestMotionPermission() {
  if (typeof DeviceMotionEvent !== 'undefined' && typeof DeviceMotionEvent.requestPermission === 'function') {
    try { return await DeviceMotionEvent.requestPermission(); } catch { return 'denied'; }
  }
  return 'granted';
}

export class Recorder {
  constructor(onUpdate) {
    this.onUpdate = onUpdate || (() => {});
    this.reset();
  }
  reset() {
    this.recording = false;
    this.motion = []; this.gps = [];
    this.t0 = 0; this.aligner = new Aligner();
    this.watchId = null; this.wakeLock = null;
    this.lastSpeed = 0; this.lastSpeedT = 0; this.dvdt = 0;
    this.speedKmh = 0; this.aLon = 0; this.aLat = 0; this.aVert = 0; this.bump = 0;
    this.bumpMeter = new BumpMeter(50); this.trail = [];
    this.state = 'idle'; // idle | static | aligning | ready
    this.events = 0; this.lastEventT = 0;
    this.mountWarned = false; this.hiddenGaps = 0;
    this.meta = null; this._motionHandler = null; this._visHandler = null;
    this.gpsCount = 0; this.lastGpsAcc = null;
  }

  async start(meta) {
    if (this.recording) return;
    this.reset();
    this.meta = meta;
    this.recording = true;
    this.t0 = performance.now();
    this.state = 'static';

    // 屏幕常亮
    try {
      if ('wakeLock' in navigator) this.wakeLock = await navigator.wakeLock.request('screen');
    } catch { /* 不支持则忽略，UI 会提示手动常亮 */ }

    // GPS
    if (hasGeo) {
      this.watchId = navigator.geolocation.watchPosition(
        pos => this._onGps(pos),
        err => { this.geoError = err.message; this._emit(); },
        { enableHighAccuracy: true, maximumAge: 0, timeout: 15000 }
      );
    }

    // 运动传感器
    this._motionHandler = e => this._onMotion(e);
    window.addEventListener('devicemotion', this._motionHandler);

    // 切后台警告（PWA 后台会丢帧）
    this._visHandler = () => {
      if (document.hidden && this.recording) { this.hiddenGaps++; this._emit(); }
      else if (!document.hidden && this.recording) this._reacquireWake();
    };
    document.addEventListener('visibilitychange', this._visHandler);

    this._emit();
  }

  async _reacquireWake() {
    try { if ('wakeLock' in navigator && !this.wakeLock) this.wakeLock = await navigator.wakeLock.request('screen'); } catch { /* ignore */ }
  }

  _onGps(pos) {
    if (!this.recording) return;
    const t = performance.now() - this.t0;
    const c = pos.coords;
    const speed = (typeof c.speed === 'number' && isFinite(c.speed) && c.speed >= 0) ? c.speed : null;
    this.gps.push([Math.round(t), c.latitude, c.longitude, speed, (typeof c.heading === 'number' && isFinite(c.heading)) ? c.heading : null, c.accuracy ?? null]);
    this.gpsCount++;
    this.lastGpsAcc = c.accuracy;
    if (speed != null) {
      const dt = (t - this.lastSpeedT) / 1000;
      if (dt > 0.2) { this.dvdt = (speed - this.lastSpeed) / dt; this.lastSpeed = speed; this.lastSpeedT = t; }
      this.speedKmh = speed * 3.6;
    }
    this._emit();
  }

  _onMotion(e) {
    if (!this.recording) return;
    const t = performance.now() - this.t0;
    const a = e.accelerationIncludingGravity;
    if (!a || a.x == null) return;
    const r = e.rotationRate || {};
    // rotationRate: alpha=绕z, beta=绕x, gamma=绕y → 设备系角速度向量 [x,y,z]=[beta,gamma,alpha]
    const rx = r.beta || 0, ry = r.gamma || 0, rz = r.alpha || 0;
    this.motion.push([Math.round(t), +a.x.toFixed(3), +a.y.toFixed(3), +a.z.toFixed(3), +rx.toFixed(3), +ry.toFixed(3), +rz.toFixed(3)]);

    // 实时分解（与离线分析共用 Aligner）
    const dt = e.interval ? e.interval / 1000 : 0.02;
    const res = this.aligner.push([a.x, a.y, a.z], [rx * Math.PI / 180, ry * Math.PI / 180, rz * Math.PI / 180], this.lastSpeed, this.dvdt, dt);
    if (res) {
      this.aLon = isFinite(res.aLon) ? res.aLon : 0;
      this.aLat = isFinite(res.aLat) ? res.aLat : 0;
      this.aVert = isFinite(res.vert) ? res.vert : 0;
      this.bump = this.bumpMeter.push(res.vert, dt);
      // G 值球轨迹（最近 80 点）
      this.trail.push({ lon: this.aLon, lat: this.aLat });
      if (this.trail.length > 80) this.trail.shift();
      if (!this.aligner.calibrated) this.state = 'static';
      else if (!this.aligner.forwardReady) this.state = 'aligning';
      else this.state = 'ready';
      if (this.aligner.mountChanges > 0 && !this.mountWarned) { this.mountWarned = true; }
      // 实时事件提示
      const now = t / 1000;
      if (now - this.lastEventT > 1.5) {
        if (this.aLon < -3.0 || this.aLon > 2.8 || Math.abs(this.aLat) > 3.2) { this.events++; this.lastEventT = now; this._flash = now; }
      }
    }
    // 限频刷新 UI（约 5Hz）
    if (!this._lastEmit || t - this._lastEmit > 200) { this._lastEmit = t; this._emit(); }
  }

  _emit() {
    this.onUpdate({
      recording: this.recording,
      state: this.state,
      elapsed: this.recording ? (performance.now() - this.t0) / 1000 : 0,
      speedKmh: this.speedKmh,
      aLon: this.aLon, aLat: this.aLat, aVert: this.aVert, bump: this.bump, trail: this.trail,
      motionCount: this.motion.length, gpsCount: this.gpsCount,
      events: this.events,
      forwardConf: this.aligner.conf,
      mountWarned: this.mountWarned,
      hiddenGaps: this.hiddenGaps,
      geoError: this.geoError,
      gpsAcc: this.lastGpsAcc,
      flash: this._flash && (performance.now() - this.t0) / 1000 - this._flash < 1.0,
      wakeLock: !!this.wakeLock,
    });
  }

  async stop() {
    if (!this.recording) return null;
    this.recording = false;
    window.removeEventListener('devicemotion', this._motionHandler);
    document.removeEventListener('visibilitychange', this._visHandler);
    if (this.watchId != null) navigator.geolocation.clearWatch(this.watchId);
    try { if (this.wakeLock) { await this.wakeLock.release(); this.wakeLock = null; } } catch { /* ignore */ }
    const endedAt = Date.now();
    const session = {
      id: `${this.meta.driver}-${this.meta.route}-${this.meta.startedAt}`,
      driver: this.meta.driver, route: this.meta.route, note: this.meta.note || '',
      startedAt: this.meta.startedAt, endedAt,
      motion: this.motion, gps: this.gps,
    };
    this._emit();
    return session;
  }
}
