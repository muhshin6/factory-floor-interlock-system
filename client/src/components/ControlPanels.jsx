import React, { useEffect, useState } from 'react';

export function ControlPanels({
  junction,
  busyKey,
  onArriveVehicle,
  onCommand,
  onControllerMode,
  onControllerAck,
  onStressTest,
  stressResults
}) {
  const [vehicleId, setVehicleId] = useState('TRK-101');
  const [vehicleType, setVehicleType] = useState('TRUCK');
  const [direction, setDirection] = useState('NS');
  const [sequenceNo, setSequenceNo] = useState(1);
  const [eventId, setEventId] = useState('');
  const [customCmdId, setCustomCmdId] = useState('');
  const [delayMs, setDelayMs] = useState(4000);

  useEffect(() => {
    if (junction?.pending_command?.command_id) {
      setCustomCmdId(junction.pending_command.command_id);
    }
  }, [junction?.pending_command?.command_id]);

  if (!junction) return null;

  const handleArrivalSubmit = async (e) => {
    e.preventDefault();
    const usedEventId = eventId.trim() || `evt-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    const ok = await onArriveVehicle({
      event_id: usedEventId,
      junction_id: junction.id,
      event_type: 'VEHICLE_ARRIVED',
      vehicle_id: vehicleId.trim(),
      vehicle_type: vehicleType,
      direction,
      sequence_no: Number(sequenceNo),
      timestamp: new Date().toISOString()
    });
    if (ok) {
      setSequenceNo((s) => Number(s) + 1);
      setEventId('');
    }
  };

  const handleQuickEmergency = async (dir) => {
    const id = `AMB-${Math.floor(100 + Math.random() * 900)}`;
    await onArriveVehicle({
      event_id: `em-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      junction_id: junction.id,
      event_type: 'VEHICLE_ARRIVED',
      vehicle_id: id,
      vehicle_type: 'EMERGENCY',
      direction: dir,
      sequence_no: 1,
      timestamp: new Date().toISOString()
    });
  };

  const pendingCmd = junction.pending_command;
  const targetSignals = pendingCmd?.target_signals || { NS: 'RED', EW: 'RED' };

  return (
    <div className="controls-grid">
      <section className="card">
        <h2>Telemetry Arrival Simulator</h2>
        <form className="form-grid" onSubmit={handleArrivalSubmit}>
          <label>
            Vehicle ID
            <input
              value={vehicleId}
              onChange={(e) => setVehicleId(e.target.value)}
              required
              maxLength={60}
            />
          </label>
          <label>
            Vehicle Type
            <select value={vehicleType} onChange={(e) => setVehicleType(e.target.value)}>
              <option value="TRUCK">TRUCK (weight 6)</option>
              <option value="FORKLIFT">FORKLIFT (weight 3)</option>
              <option value="EMPLOYEE_VEHICLE">EMPLOYEE_VEHICLE (weight 1)</option>
              <option value="EMERGENCY">EMERGENCY (preempt)</option>
            </select>
          </label>
          <label>
            Direction
            <select value={direction} onChange={(e) => setDirection(e.target.value)}>
              <option value="NS">NORTH / SOUTH (NS)</option>
              <option value="EW">EAST / WEST (EW)</option>
            </select>
          </label>
          <label>
            Sequence No
            <input
              type="number"
              min={1}
              value={sequenceNo}
              onChange={(e) => setSequenceNo(e.target.value)}
              required
            />
          </label>
          <label className="span-2">
            Event ID (leave blank for auto, or reuse to test duplicate idempotency)
            <input
              value={eventId}
              placeholder="Auto-generated unique event_id"
              onChange={(e) => setEventId(e.target.value)}
              maxLength={80}
            />
          </label>
          <div className="btn-row span-2">
            <button type="submit" className="btn btn-primary" disabled={busyKey === 'arrive'}>
              {busyKey === 'arrive' ? 'Sending...' : 'Send VEHICLE_ARRIVED'}
            </button>
            <button
              type="button"
              className="btn btn-danger"
              disabled={busyKey === 'arrive'}
              onClick={() => handleQuickEmergency('NS')}
            >
              Emergency NS
            </button>
            <button
              type="button"
              className="btn btn-danger"
              disabled={busyKey === 'arrive'}
              onClick={() => handleQuickEmergency('EW')}
            >
              Emergency EW
            </button>
          </div>
        </form>
      </section>

      <section className="card">
        <h2>Operator Intent Commands</h2>
        <p className="muted small">
          Commands submit intent only — never raw signals. 5s YELLOW + 2s ALL_RED clearance cannot be skipped.
        </p>
        <div className="btn-stack">
          <button
            type="button"
            className="btn btn-outline"
            disabled={busyKey === 'cmd-ns'}
            onClick={() => onCommand('cmd-ns', { command: 'MANUAL_GREEN_REQUEST', direction: 'NS' })}
          >
            {busyKey === 'cmd-ns' ? 'Requesting...' : 'Manual NS Green (30s Lease)'}
          </button>
          <button
            type="button"
            className="btn btn-outline"
            disabled={busyKey === 'cmd-ew'}
            onClick={() => onCommand('cmd-ew', { command: 'MANUAL_GREEN_REQUEST', direction: 'EW' })}
          >
            {busyKey === 'cmd-ew' ? 'Requesting...' : 'Manual EW Green (30s Lease)'}
          </button>
          <button
            type="button"
            className="btn btn-secondary"
            disabled={busyKey === 'cmd-auto'}
            onClick={() => onCommand('cmd-auto', { command: 'RETURN_TO_AUTOMATIC' })}
          >
            {busyKey === 'cmd-auto' ? 'Switching...' : 'Return to Automatic'}
          </button>
          <button
            type="button"
            className="btn btn-warning"
            disabled={!junction.fault_lockout || busyKey === 'cmd-recover'}
            onClick={() => onCommand('cmd-recover', { command: 'CLEAR_FAULT' })}
          >
            {busyKey === 'cmd-recover' ? 'Verifying...' : 'Verify & Clear Fault Lockout'}
          </button>
        </div>

        <hr className="divider" />
        <h3>Concurrent Stress Test (Real API)</h3>
        <div className="btn-row">
          <button
            type="button"
            className="btn btn-primary"
            disabled={busyKey === 'stress-mixed'}
            onClick={() => onStressTest('mixed')}
          >
            {busyKey === 'stress-mixed'
              ? 'Running 5 mixed...'
              : 'Concurrent Stress Test (Truck + Emergency + Manual)'}
          </button>
          <button
            type="button"
            className="btn btn-outline"
            disabled={busyKey === 'stress-distinct'}
            onClick={() => onStressTest('distinct')}
          >
            {busyKey === 'stress-distinct' ? 'Running 5 parallel...' : 'Burst 5 Vehicles'}
          </button>
          <button
            type="button"
            className="btn btn-outline"
            disabled={busyKey === 'stress-duplicate'}
            onClick={() => onStressTest('duplicate')}
          >
            {busyKey === 'stress-duplicate' ? 'Testing race...' : 'Duplicate ID Race (5x)'}
          </button>
        </div>
        {stressResults.length > 0 && (
          <ul className="stress-log">
            {stressResults.map((item, idx) => (
              <li key={idx} className={item.ok ? 'stress-ok' : 'stress-err'}>
                <strong>#{idx + 1}</strong> {item.label}: {item.summary}
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="card span-all">
        <div className="card-header">
          <div>
            <h2>PLC Controller Simulation & Fault Injection</h2>
            <p className="muted small">
              Switch to <code>MANUAL</code> to hold ACKs and test NACK / OFFLINE / Timeout / Delayed ACK.
            </p>
          </div>
          <div className="btn-row">
            {['AUTO_ACK', 'MANUAL', 'OFFLINE'].map((m) => (
              <button
                key={m}
                type="button"
                className={`btn btn-sm ${
                  junction.controller.response_mode === m ? 'btn-primary' : 'btn-outline'
                }`}
                disabled={busyKey === `ctrl-mode-${m}`}
                onClick={() => onControllerMode(m)}
              >
                {m}
              </button>
            ))}
          </div>
        </div>

        <div className="plc-controls">
          <label>
            Target Command ID
            <input
              value={customCmdId}
              placeholder="cmd-junction-a-..."
              onChange={(e) => setCustomCmdId(e.target.value)}
            />
          </label>
          <label>
            Delay (ms)
            <input
              type="number"
              min={0}
              max={30000}
              value={delayMs}
              onChange={(e) => setDelayMs(Number(e.target.value))}
            />
          </label>
          <div className="btn-row plc-actions">
            <button
              type="button"
              className="btn btn-sm btn-primary"
              disabled={!customCmdId.trim() || busyKey === 'ack'}
              onClick={() =>
                onControllerAck({
                  junction_id: junction.id,
                  command_id: customCmdId.trim(),
                  status: 'ACK',
                  actual_signals: targetSignals,
                  delay_ms: 0
                })
              }
            >
              Send ACK (Match Desired)
            </button>
            <button
              type="button"
              className="btn btn-sm btn-secondary"
              disabled={!customCmdId.trim() || busyKey === 'ack'}
              onClick={() =>
                onControllerAck({
                  junction_id: junction.id,
                  command_id: customCmdId.trim(),
                  status: 'ACK',
                  actual_signals: { NS: 'RED', EW: 'RED' },
                  delay_ms: 0
                })
              }
            >
              ACK ALL_RED
            </button>
            <button
              type="button"
              className="btn btn-sm btn-warning"
              disabled={!customCmdId.trim() || busyKey === 'ack'}
              onClick={() =>
                onControllerAck({
                  junction_id: junction.id,
                  command_id: customCmdId.trim(),
                  status: 'NACK',
                  delay_ms: 0
                })
              }
            >
              Inject NACK
            </button>
            <button
              type="button"
              className="btn btn-sm btn-danger"
              disabled={!customCmdId.trim() || busyKey === 'ack'}
              onClick={() =>
                onControllerAck({
                  junction_id: junction.id,
                  command_id: customCmdId.trim(),
                  status: 'OFFLINE',
                  delay_ms: 0
                })
              }
            >
              Inject OFFLINE
            </button>
            <button
              type="button"
              className="btn btn-sm btn-outline"
              disabled={!customCmdId.trim() || busyKey === 'ack'}
              onClick={() =>
                onControllerAck({
                  junction_id: junction.id,
                  command_id: customCmdId.trim(),
                  status: 'ACK',
                  actual_signals: targetSignals,
                  delay_ms: Number(delayMs) || 4000
                })
              }
            >
              Delayed ACK ({delayMs}ms)
            </button>
          </div>
        </div>
      </section>
    </div>
  );
}

