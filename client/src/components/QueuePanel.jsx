import React from 'react';

function AxisQueue({ axis, vehicles, score, onClearVehicle, busyKey }) {
  return (
    <div className="queue-col">
      <div className="queue-header">
        <h3>
          {axis} Queue <span className="badge">{vehicles.length}</span>
        </h3>
        <div className="score-chip">Score: {score?.totalScore ?? 0}</div>
      </div>

      <div className="score-breakdown muted">
        Count: {score?.count ?? 0} | Weight: {score?.priorityWeightSum ?? 0} | Oldest:{' '}
        {score?.oldestWaitSeconds ?? 0}s | Boost: +{score?.starvationBoost ?? 0}
      </div>

      {vehicles.length === 0 ? (
        <div className="empty-box">No waiting vehicles in {axis}</div>
      ) : (
        <ul className="vehicle-list">
          {vehicles.map((v) => {
            const key = `clear-${v.vehicle_id}`;
            return (
              <li key={v.vehicle_id} className="vehicle-row">
                <div>
                  <span className={`vtype-tag vtype-${v.vehicle_type.toLowerCase()}`}>
                    {v.vehicle_type}
                  </span>{' '}
                  <strong>{v.vehicle_id}</strong>
                  <div className="muted small">
                    Seq #{v.sequence_no} · Arrived {new Date(v.arrived_at).toLocaleTimeString()}
                  </div>
                </div>
                <button
                  type="button"
                  className="btn btn-sm btn-outline"
                  disabled={busyKey === key}
                  onClick={() => onClearVehicle(v)}
                >
                  {busyKey === key ? 'Clearing...' : 'Clear'}
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

export function QueuePanel({ junction, onClearVehicle, busyKey }) {
  if (!junction) return null;

  return (
    <section className="card">
      <div className="card-header">
        <h2>Active Bay & Corridor Queues</h2>
        <span className="muted small">
          Scoring = Count + Weight (TRUCK 6, FORKLIFT 3, EMP 1) + Wait/5s + Starvation(+20 at 60s)
        </span>
      </div>
      <div className="queue-grid">
        <AxisQueue
          axis="NS"
          vehicles={junction.queues.NS}
          score={junction.scoring.NS}
          onClearVehicle={onClearVehicle}
          busyKey={busyKey}
        />
        <AxisQueue
          axis="EW"
          vehicles={junction.queues.EW}
          score={junction.scoring.EW}
          onClearVehicle={onClearVehicle}
          busyKey={busyKey}
        />
      </div>
    </section>
  );
}

