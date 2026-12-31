import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

class BoundStatement {
  constructor(owner, sql) {
    this.owner = owner;
    this.sql = sql;
    this.values = [];
  }
  bind(...values) {
    this.values = values;
    return this;
  }
  first() {
    return this.owner.raw.prepare(this.sql).get(...this.values) ?? null;
  }
  all() {
    return { results: this.owner.raw.prepare(this.sql).all(...this.values) };
  }
  run() {
    const result = this.owner.raw.prepare(this.sql).run(...this.values);
    return { meta: { changes: Number(result.changes), last_row_id: Number(result.lastInsertRowid ?? 0) } };
  }
}

export class D1TestDatabase {
  constructor({ migrations = true } = {}) {
    this.raw = new DatabaseSync(':memory:');
    this.raw.exec('PRAGMA foreign_keys = ON');
    if (migrations) {
      for (const migration of ['0001_init.sql', '0002_durable_rounds.sql', '0003_independent_agent_ingress.sql', '0004_agent_memories.sql']) {
        this.raw.exec(readFileSync(resolve(ROOT, 'migrations', migration), 'utf8'));
      }
    }
  }
  prepare(sql) { return new BoundStatement(this, sql); }
  batch(statements) {
    this.raw.exec('BEGIN');
    try {
      const results = statements.map(statement => statement.run());
      this.raw.exec('COMMIT');
      return results;
    } catch (error) {
      this.raw.exec('ROLLBACK');
      throw error;
    }
  }
  close() { this.raw.close(); }
}
