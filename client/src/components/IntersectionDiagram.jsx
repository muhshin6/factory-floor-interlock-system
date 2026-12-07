import React from 'react';

function SignalBadge({ label, color }) {
  const normalized = color || 'UNKNOWN';
  return (
    <span className={`signal-badge signal-${normalized.toLowerCase()}`}>
      <span className="signal-dot" aria-hidden="true" />
      <span>{label ? `${label}: ${normalized}` : normalized}</span>
    </span>
  );
}

function LightStack({ axis, desired, actual }) {
  const renderLamp = (lampColor, isActive) => (
    <div
      className={`lamp lamp-${lampColor.toLowerCase()} ${isActive ? 'lamp-on' : 'lamp-off'}`}
      title={`${axis} ${lampColor}`}
    >
      {lampColor[0]}
    </div>
  );

  return (
    <div className="light-stack-card">
      <div className="light-stack-title">{axis} Axis</div>
      <div className="light-stack-pair">
        <div>
          <div className="mini-label">ACTUAL</div>
          <div className="traffic-housing">
            {actual === 'UNKNOWN' ? (
              <div className="lamp-unknown">?</div>
            ) : (
              <>
                {renderLamp('RED', actual === 'RED')}
                {renderLamp('YELLOW', actual === 'YELLOW')}
                {renderLamp('GREEN', actual === 'GREEN')}
              </>
            )}
          </div>
          <SignalBadge color={actual} />
        </div>
        <div>
          <div className="mini-label">DESIRED</div>
          <div className="traffic-housing">
            {renderLamp('RED', desired === 'RED')}
            {renderLamp('YELLOW', desired === 'YELLOW')}
            {renderLamp('GREEN', desired === 'GREEN')}
          </div>
          <SignalBadge color={desired} />
        </div>
      </div>
    </div>
  );
}

export function IntersectionDiagram({ junction }) {
  if (!junction) return null;

  const { desired_signals, actual_signals, queue_counts, mode, phase_state, pending_command, manual_lease, controller } =
    junction;

  const conflictWarning =
    (actual_signals.NS === 'GREEN' && actual_signals.EW === 'GREEN') ||
    (desired_signals.NS === 'GREEN' && desired_signals.EW === 'GREEN');

  return (
    <section className="card">
      <div className="card-header">
        <div>
          <h2>Intersection Status — {junction.name}</h2>
          <p className="muted">
            ID: <code>{junction.id}</code> | Rev: <strong>#{junction.revision}</strong> | Phase:{' '}
            <strong>{phase_state}</strong>
          </p>
        </div>
        <div className="status-pills">
          <span className={`mode-pill mode-${mode.toLowerCase()}`}>MODE: {mode}</span>
          <span className={`ctrl-pill ctrl-${controller.status.toLowerCase()}`}>
            PLC: {controller.status} ({controller.response_mode})
          </span>
        </div>
      </div>

      {conflictWarning && (
        <div className="alert alert-danger">
          CRITICAL SAFETY ALERT: Conflicting GREEN signals detected!
        </div>
      )}

      <div className="intersection-grid">
        <div className="intersection-map" aria-label="Factory floor intersection diagram">
          <div className="road-ns">
            <span className="road-label">N / S Corridor ({queue_counts.NS} waiting)</span>
          </div>
          <div className="road-ew">
            <span className="road-label">E / W Bay ({queue_counts.EW} waiting)</span>
          </div>
          <div className="intersection-box">
            <div className="box-line">
              <span>NS Act:</span>
              <SignalBadge color={actual_signals.NS} />
            </div>
            <div className="box-line">
              <span>EW Act:</span>
              <SignalBadge color={actual_signals.EW} />
            </div>
          </div>
        </div>

        <div className="signals-compare">
          <LightStack axis="NS" desired={desired_signals.NS} actual={actual_signals.NS} />
          <LightStack axis="EW" desired={desired_signals.EW} actual={actual_signals.EW} />
        </div>
      </div>

      <div className="telemetry-strip">
        <div className="strip-item">
          <span className="mini-label">PENDING CONTROLLER COMMAND</span>
          {pending_command ? (
            <code>
              {pending_command.command_id} → NS:{pending_command.target_signals.NS} / EW:
              {pending_command.target_signals.EW} (timeout:{' '}
              {new Date(pending_command.timeout_at).toLocaleTimeString()})
            </code>
          ) : (
            <span className="muted">None (in sync)</span>
          )}
        </div>
        <div className="strip-item">
          <span className="mini-label">MANUAL LEASE</span>
          {manual_lease ? (
            <span>
              <strong>{manual_lease.direction}</strong> expires{' '}
              {new Date(manual_lease.expires_at).toLocaleTimeString()}
            </span>
          ) : (
            <span className="muted">Inactive</span>
          )}
        </div>
      </div>
    </section>
  );
}

