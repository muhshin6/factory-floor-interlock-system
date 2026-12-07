import React, { useState } from 'react';
import { interlockApi } from './api/interlockApi.js';
import { ControlPanels } from './components/ControlPanels.jsx';
import { HistoryPanel } from './components/HistoryPanel.jsx';
import { IntersectionDiagram } from './components/IntersectionDiagram.jsx';
import { QueuePanel } from './components/QueuePanel.jsx';
import { useJunctionPolling } from './hooks/useJunctionPolling.js';

export default function App() {
  const [selectedId, setSelectedId] = useState('junction-a');
  const [historyFilters, setHistoryFilters] = useState({
    event_type: '',
    direction: '',
    mode: '',
    limit: 25,
    offset: 0
  });
  const [newJunctionId, setNewJunctionId] = useState('');
  const [newJunctionName, setNewJunctionName] = useState('');
  const [busyKey, setBusyKey] = useState(null);
  const [bannerError, setBannerError] = useState(null);
  const [bannerSuccess, setBannerSuccess] = useState(null);
  const [stressResults, setStressResults] = useState([]);

  const {
    junctions,
    activeJunction,
    history,
    loading,
    isStale,
    connectionError,
    lastUpdatedAt,
    refreshNow
  } = useJunctionPolling(selectedId, historyFilters);

  const runAction = async (key, fn, successMsg) => {
    setBusyKey(key);
    setBannerError(null);
    setBannerSuccess(null);
    try {
      const result = await fn();
      if (successMsg) setBannerSuccess(successMsg);
      await refreshNow();
      return result;
    } catch (err) {
      setBannerError(`${err.code || 'ERROR'}: ${err.message}`);
      await refreshNow();
      return null;
    } finally {
      setBusyKey(null);
    }
  };

  const handleCreateJunction = async (e) => {
    e.preventDefault();
    const id = newJunctionId.trim();
    const name = newJunctionName.trim();
    const res = await runAction(
      'create-junction',
      () => interlockApi.createJunction({ id, name }),
      `Created junction "${id}" (verifying initial ALL_RED clearance).`
    );
    if (res?.junction) {
      setSelectedId(res.junction.id);
      setNewJunctionId('');
      setNewJunctionName('');
    }
  };

  const handleArriveVehicle = async (payload) => {
    const res = await runAction(
      'arrive',
      () => interlockApi.sendTelemetry(payload),
      `Telemetry ${payload.vehicle_id} (${payload.direction}): accepted.`
    );
    return Boolean(res);
  };

  const handleClearVehicle = async (vehicle) => {
    await runAction(
      `clear-${vehicle.vehicle_id}`,
      () =>
        interlockApi.sendTelemetry({
          event_id: `clr-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          junction_id: activeJunction.id,
          event_type: 'VEHICLE_CLEARED',
          vehicle_id: vehicle.vehicle_id,
          vehicle_type: vehicle.vehicle_type,
          direction: vehicle.direction,
          sequence_no: vehicle.sequence_no + 1,
          timestamp: new Date().toISOString()
        }),
      `Cleared ${vehicle.vehicle_id} from ${vehicle.direction}.`
    );
  };

  const handleCommand = async (key, payload) => {
    await runAction(
      key,
      () => interlockApi.sendCommand(activeJunction.id, payload),
      `Command ${payload.command} applied.`
    );
  };

  const handleControllerMode = async (responseMode) => {
    await runAction(
      `ctrl-mode-${responseMode}`,
      () =>
        interlockApi.setControllerMode({
          junction_id: activeJunction.id,
          response_mode: responseMode
        }),
      `Controller mode set to ${responseMode}.`
    );
  };

  const handleControllerAck = async (payload) => {
    await runAction(
      'ack',
      () => interlockApi.sendControllerAck(payload),
      payload.delay_ms > 0
        ? `Scheduled ${payload.status} in ${payload.delay_ms}ms.`
        : `Controller ${payload.status} delivered.`
    );
  };

  const handleStressTest = async (kind) => {
    if (!activeJunction) return;
    const key = `stress-${kind}`;
    setBusyKey(key);
    setBannerError(null);
    setBannerSuccess(null);

    const ts = new Date().toISOString();
    const base = Date.now();

    let tasks;
    if (kind === 'duplicate') {
      tasks = Array.from({ length: 5 }, (_, idx) => ({
        label: `dup-${idx + 1}`,
        run: () =>
          interlockApi.sendTelemetry({
            event_id: `dup-${base}`,
            junction_id: activeJunction.id,
            event_type: 'VEHICLE_ARRIVED',
            vehicle_id: `DUP-TRK-${base % 1000}`,
            vehicle_type: 'TRUCK',
            direction: 'NS',
            sequence_no: 1,
            timestamp: ts
          })
      }));
    } else if (kind === 'mixed') {
      tasks = [
        {
          label: `S-TRK-${base % 1000} (NS)`,
          run: () =>
            interlockApi.sendTelemetry({
              event_id: `mix-${base}-0`,
              junction_id: activeJunction.id,
              event_type: 'VEHICLE_ARRIVED',
              vehicle_id: `S-TRK-${base % 1000}`,
              vehicle_type: 'TRUCK',
              direction: 'NS',
              sequence_no: 1,
              timestamp: ts
            })
        },
        {
          label: `S-FRK-${base % 1000} (EW)`,
          run: () =>
            interlockApi.sendTelemetry({
              event_id: `mix-${base}-1`,
              junction_id: activeJunction.id,
              event_type: 'VEHICLE_ARRIVED',
              vehicle_id: `S-FRK-${base % 1000}`,
              vehicle_type: 'FORKLIFT',
              direction: 'EW',
              sequence_no: 1,
              timestamp: ts
            })
        },
        {
          label: `S-AMB-${base % 1000} EMERGENCY (EW)`,
          run: () =>
            interlockApi.sendTelemetry({
              event_id: `mix-${base}-2`,
              junction_id: activeJunction.id,
              event_type: 'VEHICLE_ARRIVED',
              vehicle_id: `S-AMB-${base % 1000}`,
              vehicle_type: 'EMERGENCY',
              direction: 'EW',
              sequence_no: 1,
              timestamp: ts
            })
        },
        {
          label: 'MANUAL_GREEN_REQUEST (NS)',
          run: () =>
            interlockApi.sendCommand(activeJunction.id, {
              command: 'MANUAL_GREEN_REQUEST',
              direction: 'NS'
            })
        },
        {
          label: `S-EMP-${base % 1000} (NS)`,
          run: () =>
            interlockApi.sendTelemetry({
              event_id: `mix-${base}-4`,
              junction_id: activeJunction.id,
              event_type: 'VEHICLE_ARRIVED',
              vehicle_id: `S-EMP-${base % 1000}`,
              vehicle_type: 'EMPLOYEE_VEHICLE',
              direction: 'NS',
              sequence_no: 1,
              timestamp: ts
            })
        }
      ];
    } else {
      tasks = [
        { vehicle_id: `S-TRK-${base % 1000}`, vehicle_type: 'TRUCK', direction: 'NS' },
        { vehicle_id: `S-FRK-${base % 1000}`, vehicle_type: 'FORKLIFT', direction: 'EW' },
        { vehicle_id: `S-EMP-${base % 1000}`, vehicle_type: 'EMPLOYEE_VEHICLE', direction: 'NS' },
        { vehicle_id: `S-FRK2-${base % 1000}`, vehicle_type: 'FORKLIFT', direction: 'EW' },
        { vehicle_id: `S-TRK2-${base % 1000}`, vehicle_type: 'TRUCK', direction: 'EW' }
      ].map((item, idx) => ({
        label: `${item.vehicle_id} (${item.direction})`,
        run: () =>
          interlockApi.sendTelemetry({
            event_id: `stress-${base}-${idx}`,
            junction_id: activeJunction.id,
            event_type: 'VEHICLE_ARRIVED',
            vehicle_id: item.vehicle_id,
            vehicle_type: item.vehicle_type,
            direction: item.direction,
            sequence_no: 1,
            timestamp: ts
          })
      }));
    }

    const settled = await Promise.allSettled(tasks.map((t) => t.run()));

    const formatted = settled.map((res, idx) => {
      const label = tasks[idx].label;
      if (res.status === 'fulfilled') {
        return {
          ok: true,
          label,
          summary: `${res.value.status}${res.value.duplicate ? ' (idempotent)' : ''}`
        };
      }
      return {
        ok: false,
        label,
        summary: `${res.reason?.code || 'ERR'}: ${res.reason?.message || 'Failed'}`
      };
    });

    setStressResults(formatted);
    await refreshNow();
    setBusyKey(null);
  };

  return (
    <div className="app-shell">
      <header className="topbar">
        <div>
          <h1>Factory Floor Traffic &amp; Bay Interlock Console</h1>
          <p className="muted small">
            Software Simulation · Serialized SQLite Interlock · Safe 5s Yellow / 2s All-Red Clearance
          </p>
        </div>

        <div className="topbar-controls">
          <label className="inline-field">
            <span>Active Junction</span>
            <select
              value={activeJunction?.id || selectedId}
              onChange={(e) => {
                setSelectedId(e.target.value);
                setStressResults([]);
                setHistoryFilters((f) => ({ ...f, offset: 0 }));
              }}
            >
              {junctions.map((j) => (
                <option key={j.id} value={j.id}>
                  {j.name} ({j.id})
                </option>
              ))}
            </select>
          </label>

          <form className="create-junction-form" onSubmit={handleCreateJunction}>
            <input
              placeholder="junction-b"
              value={newJunctionId}
              onChange={(e) => setNewJunctionId(e.target.value)}
              required
              pattern="[a-zA-Z0-9_-]{2,40}"
              title="2-40 chars: letters, numbers, - or _"
            />
            <input
              placeholder="Junction B - Dock"
              value={newJunctionName}
              onChange={(e) => setNewJunctionName(e.target.value)}
              required
            />
            <button
              type="submit"
              className="btn btn-sm btn-primary"
              disabled={busyKey === 'create-junction'}
            >
              {busyKey === 'create-junction' ? 'Creating...' : '+ Add Junction'}
            </button>
          </form>
        </div>
      </header>

      <main className="main-content">
        {isStale && (
          <div className="alert alert-danger">
            <strong>STALE DATA — API DISCONNECTED:</strong> {connectionError}. Showing last known
            snapshot from {lastUpdatedAt ? new Date(lastUpdatedAt).toLocaleTimeString() : 'earlier'}.
          </div>
        )}

        {activeJunction?.fault_lockout && (
          <div className="alert alert-warning fault-banner">
            <div>
              <strong>FAULT LOCKOUT / DEGRADED MODE ({activeJunction.fault_reason}):</strong>{' '}
              Green signals are locked out. Controller must confirm ALL_RED for 2s before recovery.
            </div>
            <button
              type="button"
              className="btn btn-sm btn-warning"
              disabled={busyKey === 'cmd-recover'}
              onClick={() => handleCommand('cmd-recover', { command: 'CLEAR_FAULT' })}
            >
              {busyKey === 'cmd-recover' ? 'Verifying...' : 'Verify & Clear Fault'}
            </button>
          </div>
        )}

        {bannerError && (
          <div className="alert alert-danger" role="alert">
            {bannerError}
          </div>
        )}

        {bannerSuccess && (
          <div className="alert alert-success" role="status">
            {bannerSuccess}
          </div>
        )}

        {loading && !activeJunction ? (
          <div className="card">Connecting to Factory Interlock backend...</div>
        ) : (
          <>
            <IntersectionDiagram junction={activeJunction} />
            <QueuePanel
              junction={activeJunction}
              onClearVehicle={handleClearVehicle}
              busyKey={busyKey}
            />
            <ControlPanels
              junction={activeJunction}
              busyKey={busyKey}
              onArriveVehicle={handleArriveVehicle}
              onCommand={handleCommand}
              onControllerMode={handleControllerMode}
              onControllerAck={handleControllerAck}
              onStressTest={handleStressTest}
              stressResults={stressResults}
            />
            <HistoryPanel
              history={history}
              filters={historyFilters}
              onChangeFilters={setHistoryFilters}
            />
          </>
        )}
      </main>
    </div>
  );
}

