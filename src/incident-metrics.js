import { db, listUsers } from "./db.js";

const OPEN_STATES = new Set(["new", "in_review", "assigned", "in_progress"]);

function nextDay(date) {
  const value = new Date(`${date}T00:00:00.000Z`);
  value.setUTCDate(value.getUTCDate() + 1);
  return value.toISOString().slice(0, 10);
}

function averageHours(values) {
  return {
    average: values.length
      ? Math.round((values.reduce((sum, value) => sum + value, 0) / values.length) * 100) / 100
      : null,
    count: values.length,
  };
}

function durationHours(start, end) {
  if (!start || !end) return null;
  const duration = (Date.parse(end) - Date.parse(start)) / 3600000;
  return Number.isFinite(duration) && duration >= 0 ? duration : null;
}

export function calculateIncidentMetrics({ communityId, from = "", to = "" }) {
  const clauses = ["communityId=?"];
  const params = [communityId];
  if (from) {
    clauses.push("createdAt>=?");
    params.push(`${from}T00:00:00.000Z`);
  }
  if (to) {
    clauses.push("createdAt<?");
    params.push(`${nextDay(to)}T00:00:00.000Z`);
  }
  const incidents = db
    .prepare(
      `SELECT * FROM community_incidents WHERE ${clauses.join(" AND ")} ORDER BY createdAt,id`,
    )
    .all(...params);
  const categories = new Map();
  const states = new Map();
  const priorities = new Map();
  const repetitions = new Map();
  const openAssignments = new Map();
  const firstResponseTimes = [];
  const assignmentTimes = [];
  const resolutionTimes = [];
  const today = new Date().toISOString().slice(0, 10);
  let overdue = 0;
  let open = 0;

  const usersById = new Map(listUsers().map((user) => [user.id, user]));
  for (const incident of incidents) {
    categories.set(incident.category, (categories.get(incident.category) || 0) + 1);
    states.set(incident.state, (states.get(incident.state) || 0) + 1);
    priorities.set(incident.priority, (priorities.get(incident.priority) || 0) + 1);

    const locationId = incident.propertyId || "common-area";
    const repetitionKey = `${locationId}\u0000${incident.category}`;
    const repetition = repetitions.get(repetitionKey) || {
      communityId,
      locationId,
      category: incident.category,
      count: 0,
    };
    repetition.count += 1;
    repetitions.set(repetitionKey, repetition);

    if (OPEN_STATES.has(incident.state)) {
      open += 1;
      if (incident.dueAt && incident.dueAt < today) overdue += 1;
      const assigneeId = incident.assignedTo || "";
      openAssignments.set(assigneeId, (openAssignments.get(assigneeId) || 0) + 1);
    }

    const firstResponse = durationHours(incident.createdAt, incident.firstResponseAt);
    const assignment = durationHours(incident.createdAt, incident.assignedAt);
    if (firstResponse !== null) firstResponseTimes.push(firstResponse);
    if (assignment !== null) assignmentTimes.push(assignment);

    const resolved =
      db
        .prepare(
          `SELECT createdAt FROM community_incident_events
       WHERE incidentId=? AND action='state-changed'
         AND json_extract(details,'$.to')='resolved'
       ORDER BY createdAt,id LIMIT 1`,
        )
        .get(incident.id)?.createdAt || incident.resolvedAt;
    const resolution = durationHours(incident.createdAt, resolved);
    if (resolution !== null) resolutionTimes.push(resolution);
  }

  const countRows = (map, keyName) =>
    [...map.entries()]
      .map(([key, count]) => ({ [keyName]: key, count }))
      .sort((a, b) => b.count - a.count || String(a[keyName]).localeCompare(String(b[keyName])));

  return {
    filters: { communityId, from, to },
    totals: {
      incidents: incidents.length,
      open,
      overdue,
    },
    byCommunity: [{ communityId, count: incidents.length }],
    byCategory: countRows(categories, "category"),
    byState: countRows(states, "state"),
    byPriority: countRows(priorities, "priority"),
    timingsHours: {
      firstResponse: averageHours(firstResponseTimes),
      assignment: averageHours(assignmentTimes),
      resolution: averageHours(resolutionTimes),
    },
    recurrence: [...repetitions.values()]
      .filter((entry) => entry.count > 1)
      .sort((a, b) => b.count - a.count || a.locationId.localeCompare(b.locationId)),
    openByAssignee: [...openAssignments.entries()]
      .map(([userId, count]) => {
        const user = usersById.get(userId);
        return {
          userId,
          name: user
            ? `${user.nombre || ""} ${user.apellido || ""}`.trim() || user.usuario
            : "Sin asignar",
          count,
        };
      })
      .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name)),
  };
}
