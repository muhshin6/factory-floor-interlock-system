import React from 'react';

export function HistoryPanel({ history, filters, onChangeFilters }) {
  const { total = 0, items = [] } = history;
  const limit = filters.limit || 25;
  const offset = filters.offset || 0;

  return (
    <section className="card">
      <div className="card-header">
        <div>
          <h2>Immutable Audit History ({total})</h2>
          <p className="muted small">Append-only SQLite audit trail (newest first)</p>
        </div>
        <div className="filter-row">
          <select
            aria-label="Filter by event category"
            value={filters.event_type || ''}
            onChange={(e) => onChangeFilters({ ...filters, event_type: e.target.value, offset: 0 })}
          >
            <option value="">All Categories</option>
            <option value="TELEMETRY">TELEMETRY</option>
            <option value="PHASE">PHASE</option>
            <option value="COMMAND">COMMAND</option>
            <option value="CONTROLLER">CONTROLLER</option>
            <option value="FAULT">FAULT</option>
            <option value="RECOVERY">RECOVERY</option>
            <option value="SYSTEM">SYSTEM</option>
          </select>

          <select
            aria-label="Filter by direction"
            value={filters.direction || ''}
            onChange={(e) => onChangeFilters({ ...filters, direction: e.target.value, offset: 0 })}
          >
            <option value="">All Directions</option>
            <option value="NS">NS</option>
            <option value="EW">EW</option>
            <option value="ALL">ALL</option>
          </select>

          <select
            aria-label="Filter by mode"
            value={filters.mode || ''}
            onChange={(e) => onChangeFilters({ ...filters, mode: e.target.value, offset: 0 })}
          >
            <option value="">All Modes</option>
            <option value="AUTOMATIC">AUTOMATIC</option>
            <option value="MANUAL">MANUAL</option>
            <option value="EMERGENCY">EMERGENCY</option>
            <option value="DEGRADED">DEGRADED</option>
          </select>
        </div>
      </div>

      {items.length === 0 ? (
        <div className="empty-box">No matching audit entries.</div>
      ) : (
        <div className="table-wrap">
          <table className="audit-table">
            <thead>
              <tr>
                <th>#</th>
                <th>Time</th>
                <th>Category</th>
                <th>Event</th>
                <th>Dir</th>
                <th>Mode</th>
                <th>Rev</th>
                <th>Details</th>
              </tr>
            </thead>
            <tbody>
              {items.map((row) => (
                <tr key={row.id}>
                  <td>{row.id}</td>
                  <td>{new Date(row.created_at).toLocaleTimeString()}</td>
                  <td>
                    <span className={`cat-tag cat-${row.event_category.toLowerCase()}`}>
                      {row.event_category}
                    </span>
                  </td>
                  <td>
                    <code>{row.event_name}</code>
                  </td>
                  <td>{row.direction || '-'}</td>
                  <td>{row.mode}</td>
                  <td>#{row.revision}</td>
                  <td>
                    <code className="details-code">{JSON.stringify(row.details)}</code>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <div className="pagination-row">
        <button
          type="button"
          className="btn btn-sm btn-outline"
          disabled={offset <= 0}
          onClick={() => onChangeFilters({ ...filters, offset: Math.max(0, offset - limit) })}
        >
          Previous
        </button>
        <span className="muted small">
          Showing {items.length === 0 ? 0 : offset + 1}–{offset + items.length} of {total}
        </span>
        <button
          type="button"
          className="btn btn-sm btn-outline"
          disabled={offset + limit >= total}
          onClick={() => onChangeFilters({ ...filters, offset: offset + limit })}
        >
          Next
        </button>
      </div>
    </section>
  );
}

