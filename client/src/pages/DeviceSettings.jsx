import { useEffect, useState } from 'react';
import { Navigate, useNavigate, useParams } from 'react-router-dom';
import { api } from '../api.js';
import { useLive } from '../live.jsx';
import { PageHeader } from '../components/Layout.jsx';
import { useUi } from '../components/ui.jsx';
import Icon from '../components/Icon.jsx';
import { fromShown, toShown } from '../format.js';

const FIELDS = ['name', 'landmark', 'pm25_threshold', 'voc_threshold', 'nox_threshold'];
const THRESHOLDS = ['pm25_threshold', 'voc_threshold', 'nox_threshold'];

// Team only (admin passcode): rename a station, set its location and thresholds, or remove it.
export default function DeviceSettings() {
  const { id } = useParams();
  const navigate = useNavigate();
  const { devices, refresh } = useLive();
  const { toast, confirm } = useUi();
  const device = devices?.find((d) => d.id === id);
  const [form, setForm] = useState(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(null);
  const [locating, setLocating] = useState(false);

  useEffect(() => {
    if (device && !form) {
      setForm({
        // VOC / NOx thresholds are typed on the 0–10 scale people see; the server keeps the sensor index.
        ...Object.fromEntries(FIELDS.map((f) => [f, toShown(f, device[f]) ?? ''])),
        name_from_gps: device.name_from_gps,
        latitude: device.latitude ?? '',
        longitude: device.longitude ?? '',
      });
    }
  }, [device, form]);

  if (device && !device.can_manage) return <Navigate to={`/devices/${id}`} replace />;
  if (!device || !form) return <PageHeader title="Settings" back={`/devices/${id}`} />;

  const set = (k) => (e) => setForm({ ...form, [k]: e.target.value });

  // Fills in where this phone is (stand next to the station). Browsers ask for permission first.
  const useHere = () => {
    if (!navigator.geolocation) {
      toast("This browser can't share a location. Type the coordinates instead.", { tone: 'danger' });
      return;
    }
    setLocating(true);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setLocating(false);
        setForm((f) => ({ ...f, latitude: pos.coords.latitude.toFixed(6), longitude: pos.coords.longitude.toFixed(6) }));
        toast(`Location filled in (accurate to about ${Math.round(pos.coords.accuracy)} m). Tap Save to keep it.`);
      },
      () => {
        setLocating(false);
        toast("Couldn't get this phone's location. Allow location access, or type the coordinates.", { tone: 'danger' });
      },
      { enableHighAccuracy: true, timeout: 20000 },
    );
  };

  const save = async (e) => {
    e.preventDefault();
    setSaving(true);
    setError(null);
    try {
      const body = { name: form.name, landmark: form.landmark || null, name_from_gps: form.name_from_gps };
      for (const f of THRESHOLDS) if (form[f] !== '') body[f] = fromShown(f, Number(form[f]));
      const lat = String(form.latitude).trim();
      const lon = String(form.longitude).trim();
      if (!lat !== !lon) throw new Error('Enter both latitude and longitude, or leave both empty.');
      const newLat = lat ? Number(lat) : null;
      const newLon = lon ? Number(lon) : null;
      if (lat && !(Math.abs(newLat) <= 90 && Math.abs(newLon) <= 180)) throw new Error('Latitude must be -90 to 90 and longitude -180 to 180.');
      if (newLat !== (device.latitude ?? null) || newLon !== (device.longitude ?? null)) {
        body.latitude = newLat;
        body.longitude = newLon;
      }
      await api.updateDevice(id, body);
      await refresh();
      toast('Station saved');
    } catch (err) {
      setError(err.message);
    } finally {
      setSaving(false);
    }
  };

  const remove = async (block) => {
    const ok = await confirm({
      title: block ? `Remove and block ${device.name}?` : `Remove ${device.name}?`,
      message: block
        ? 'Removes the station with all of its readings and alerts, and stops this device from joining again. Use this for lost or stolen hardware.'
        : 'Removes the station with all of its readings and alerts, for everyone. If its device is still switched on, it will join again as a new station.',
      confirmLabel: block ? 'Remove and block' : 'Remove station',
      danger: true,
    });
    if (!ok) return;
    try {
      await api.deleteDevice(id, { block });
      await refresh();
      toast(`${device.name} removed`);
      navigate('/');
    } catch (err) {
      toast(err.message, { tone: 'danger' });
    }
  };

  return (
    <>
      <PageHeader title="Station settings" subtitle={device.name} back={`/devices/${id}`} />
      <form className="card form" onSubmit={save}>
        <h2>Station</h2>
        <label>
          Station / location
          <input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value, name_from_gps: false })}
            placeholder="e.g. Barangay Carmen" required maxLength={100} />
        </label>
        <label>
          Landmark / spot
          <input value={form.landmark} onChange={(e) => setForm({ ...form, landmark: e.target.value, name_from_gps: false })}
            placeholder="e.g. Near the public market entrance" maxLength={200} />
        </label>
        <label className="toggle-row">
          <input type="checkbox" checked={form.name_from_gps} onChange={(e) => setForm({ ...form, name_from_gps: e.target.checked })} />
          <span>
            Name it from its location
            <span className="muted small" style={{ display: 'block', fontWeight: 400 }}>
              The station is named after the barangay at its location below, and renamed if you move it. Typing a name turns this off.
            </span>
          </span>
        </label>
        <h2>Location</h2>
        <p className="muted small">
          Where the station is mounted, shown on its page. Stand next to the station and tap the button, or type the
          coordinates (e.g. from Google Maps).
        </p>
        <button type="button" className="btn" onClick={useHere} disabled={locating}>
          <Icon name="pin" size={18} /> {locating ? 'Finding your location…' : "Use this phone's location"}
        </button>
        <div className="form-row">
          <label>Latitude<input inputMode="decimal" value={form.latitude} onChange={set('latitude')} placeholder="e.g. 14.599512" /></label>
          <label>Longitude<input inputMode="decimal" value={form.longitude} onChange={set('longitude')} placeholder="e.g. 120.984222" /></label>
        </div>
        <h2>Alert thresholds</h2>
        <p className="muted small">An alert opens when the latest reading goes above a threshold and closes when it drops back.</p>
        <label>
          Fine dust, PM2.5 (µg/m³)
          <input inputMode="decimal" value={form.pm25_threshold} onChange={set('pm25_threshold')} />
        </label>
        <div className="form-row">
          <label>Chemical fumes, VOC (0–10)<input inputMode="decimal" value={form.voc_threshold} onChange={set('voc_threshold')} /></label>
          <label>Exhaust gases, NOx (0–10)<input inputMode="decimal" value={form.nox_threshold} onChange={set('nox_threshold')} /></label>
        </div>
        {error && <p className="error" role="alert">{error}</p>}
        <button className="btn btn-primary" disabled={saving}>{saving ? 'Saving…' : 'Save changes'}</button>
      </form>

      {device.chip_id && (
        <section className="card form">
          <h2>Device</h2>
          <p className="muted small">Hardware ID <code>{device.chip_id}</code>. It joined by itself on {new Date(device.created_at).toLocaleDateString()}.</p>
        </section>
      )}

      <section className="card form danger-zone">
        <h2>Danger zone</h2>
        <button type="button" className="btn btn-danger" onClick={() => remove(false)}>Remove station</button>
        <button type="button" className="btn btn-danger" onClick={() => remove(true)}>Remove and block device</button>
      </section>
    </>
  );
}
