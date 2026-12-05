export class MemoryIndex {
  entriesById = new Map();
  sourceOwners = new Map();
  visits = new Map();

  add(entry) {
    const previous = this.entriesById.get(entry.id);
    if (previous) return previous.path;
    this.entriesById.set(entry.id, entry);
  }

  get(collection, id) {
    const entry = this.entriesById.get(id);
    if (entry?.collection === collection) return entry;
  }

  has(collection, id) {
    return this.get(collection, id) !== undefined;
  }

  *entries(collection) {
    for (const entry of this.entriesById.values()) {
      if (entry.collection === collection) yield entry;
    }
  }

  claimSource(identity, owner) {
    const previous = this.sourceOwners.get(identity);
    this.sourceOwners.set(identity, owner);
    return previous;
  }

  visit(id) {
    return this.visits.get(id);
  }

  setVisit(id, state) {
    this.visits.set(id, state);
  }
}

export async function openSqliteIndex(path) {
  const { DatabaseSync } = await import('node:sqlite');
  const database = new DatabaseSync(path);
  try {
    return new SqliteIndex(database);
  } catch (error) {
    database.close();
    throw error;
  }
}

class SqliteIndex {
  constructor(database) {
    this.database = database;
    // The database is disposable. Keep staging writes in a single transaction.
    database.exec(`
      PRAGMA journal_mode = OFF;
      BEGIN;
      CREATE TABLE entries (id TEXT PRIMARY KEY, collection TEXT, path TEXT, owner TEXT, body TEXT);
      CREATE INDEX entries_by_collection ON entries (collection);
      CREATE TABLE source_identities (identity TEXT PRIMARY KEY, owner TEXT);
      CREATE TABLE visits (id TEXT PRIMARY KEY, state INTEGER);
    `);
    this.insertEntry = database.prepare('INSERT OR IGNORE INTO entries VALUES (?, ?, ?, ?, ?)');
    this.selectPath = database.prepare('SELECT path FROM entries WHERE id = ?');
    this.selectEntry = database.prepare('SELECT * FROM entries WHERE id = ? AND collection = ?');
    this.selectExists = database.prepare('SELECT 1 FROM entries WHERE id = ? AND collection = ?');
    this.selectCollection = database.prepare('SELECT * FROM entries WHERE collection = ? ORDER BY rowid');
    this.selectSource = database.prepare('SELECT owner FROM source_identities WHERE identity = ?');
    this.saveSource = database.prepare('INSERT OR REPLACE INTO source_identities VALUES (?, ?)');
    this.selectVisit = database.prepare('SELECT state FROM visits WHERE id = ?');
    this.saveVisit = database.prepare('INSERT OR REPLACE INTO visits VALUES (?, ?)');
  }

  add({ id, collection, path, owner, item, line }) {
    // JSON string keys retain characters SQLite's TEXT bindings can alter.
    const key = JSON.stringify(id);
    const storedOwner = owner === undefined ? null : JSON.stringify(owner);
    if (!this.insertEntry.run(key, collection, path, storedOwner, line ?? JSON.stringify(item)).changes) {
      return this.selectPath.get(key).path;
    }
  }

  get(collection, id) {
    const row = this.selectEntry.get(JSON.stringify(id), collection);
    if (row) return decode(row);
  }

  has(collection, id) {
    return this.selectExists.get(JSON.stringify(id), collection) !== undefined;
  }

  *entries(collection) {
    for (const row of this.selectCollection.iterate(collection)) yield decode(row);
  }

  claimSource(identity, owner) {
    const previous = this.selectSource.get(identity);
    this.saveSource.run(identity, JSON.stringify(owner));
    if (previous) return JSON.parse(previous.owner);
  }

  visit(id) {
    return this.selectVisit.get(JSON.stringify(id))?.state;
  }

  setVisit(id, state) {
    this.saveVisit.run(JSON.stringify(id), state);
  }

  close() {
    this.database.close();
  }
}

function decode({ id, owner, collection, path, body }) {
  return { id: JSON.parse(id), owner: JSON.parse(owner), collection, path, item: JSON.parse(body) };
}
