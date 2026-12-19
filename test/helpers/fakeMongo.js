'use strict';
// A small in-memory stand-in for the MongoDB driver's Db/Collection, built on `mingo` (a MongoDB query engine in JS).
// It covers exactly the operations Cro's engine uses so the engine can be tested without a mongod binary.
const { Query, Aggregator } = require('mingo');
const { update: applyUpdate } = require('mingo/updater');
const { ObjectId } = require('mongoose').mongo;

const clone = (v) => {
  if (v instanceof ObjectId) return new ObjectId(v.toString());
  if (v instanceof Date) return new Date(v.getTime());
  if (Buffer.isBuffer(v)) return v;
  if (Array.isArray(v)) return v.map(clone);
  if (v && typeof v === 'object' && !(v.constructor && v.constructor.name === 'Binary')) { const o = {}; for (const k of Object.keys(v)) o[k] = clone(v[k]); return o; }
  return v;
};
const getPath = (doc, path) => path.split('.').reduce((o, k) => (o == null ? undefined : o[k]), doc);
const sortDocs = (docs, sort) => {
  const keys = Object.entries(sort || {});
  if (!keys.length) return docs;
  const cmp = (a, b) => (a instanceof Date && b instanceof Date ? a - b : a instanceof ObjectId && b instanceof ObjectId ? a.toString().localeCompare(b.toString()) : a < b ? -1 : a > b ? 1 : 0);
  return docs.sort((x, y) => { for (const [k, dir] of keys) { const c = cmp(getPath(x, k) ?? null, getPath(y, k) ?? null); if (c) return c * dir; } return 0; });
};
const project = (doc, projection) => {
  if (!projection) return clone(doc);
  const inc = Object.entries(projection).filter(([, v]) => v).map(([k]) => k);
  if (!inc.length) { const c = clone(doc); for (const [k, v] of Object.entries(projection)) if (!v) delete c[k]; return c; }
  const out = { _id: doc._id };
  for (const k of inc) { const v = getPath(doc, k); if (v !== undefined) out[k] = clone(v); }
  return out;
};
const baseFromFilter = (filter) => {
  const base = {};
  for (const [k, v] of Object.entries(filter || {})) if (!k.startsWith('$') && (v === null || typeof v !== 'object' || v instanceof ObjectId || v instanceof Date)) base[k] = clone(v);
  return base;
};

class Cursor {
  constructor(docs) { this.docs = docs; this._sort = null; this._skip = 0; this._limit = 0; this._proj = null; }
  sort(s) { this._sort = s; return this; }
  skip(n) { this._skip = n; return this; }
  limit(n) { this._limit = n; return this; }
  project(p) { this._proj = p; return this; }
  async toArray() {
    let d = this.docs.slice(); if (this._sort) d = sortDocs(d, this._sort);
    d = d.slice(this._skip, this._limit ? this._skip + this._limit : undefined);
    return d.map((x) => project(x, this._proj));
  }
}

class Collection {
  constructor(name) { this.name = name; this.docs = []; }
  _match(filter) { const q = new Query(filter || {}); return this.docs.filter((d) => q.test(d)); }
  find(filter, opts = {}) { const c = new Cursor(this._match(filter)); if (opts.projection) c.project(opts.projection); if (opts.sort) c.sort(opts.sort); if (opts.limit) c.limit(opts.limit); return c; }
  async findOne(filter, opts = {}) {
    let d = this._match(filter); if (opts.sort) d = sortDocs(d.slice(), opts.sort);
    return d[0] ? project(d[0], opts.projection) : null;
  }
  async insertOne(doc) { const d = clone(doc); if (!d._id) d._id = new ObjectId(); this.docs.push(d); return { insertedId: d._id }; }
  async insertMany(docs) { const ids = []; for (const x of docs) ids.push((await this.insertOne(x)).insertedId); return { insertedCount: ids.length, insertedIds: ids }; }
  _apply(doc, upd) {
    const { $setOnInsert, ...rest } = upd; applyUpdate(doc, rest);
    for (const [k, v] of Object.entries(upd.$push || {})) if (v && v.$slice) { const arr = getPath(doc, k); if (v.$slice < 0) arr.splice(0, Math.max(0, arr.length + v.$slice)); }
  }
  async _updateOne(filter, upd, { upsert = false, sort } = {}) {
    let m = this._match(filter); if (sort) m = sortDocs(m.slice(), sort);
    if (m[0]) { const before = JSON.stringify(m[0]); this._apply(m[0], clone(upd)); return { matched: 1, modified: JSON.stringify(m[0]) !== before ? 1 : 0, doc: m[0] }; }
    if (!upsert) return { matched: 0, modified: 0, doc: null };
    const d = { _id: new ObjectId(), ...baseFromFilter(filter) };
    applyUpdate(d, { ...(upd.$setOnInsert ? { $set: clone(upd.$setOnInsert) } : {}) });
    this._apply(d, clone({ ...upd, $setOnInsert: undefined }));
    this.docs.push(d); return { matched: 0, modified: 0, upserted: d._id, doc: d };
  }
  async updateOne(filter, upd, opts) { const r = await this._updateOne(filter, upd, opts); return { matchedCount: r.matched, modifiedCount: r.modified, upsertedId: r.upserted, upsertedCount: r.upserted ? 1 : 0 }; }
  async updateMany(filter, upd) {
    const m = this._match(filter); let modified = 0;
    for (const d of m) { const before = JSON.stringify(d); this._apply(d, clone(upd)); if (JSON.stringify(d) !== before) modified += 1; }
    return { matchedCount: m.length, modifiedCount: modified };
  }
  async findOneAndUpdate(filter, upd, opts = {}) {
    const m = (() => { let x = this._match(filter); if (opts.sort) x = sortDocs(x.slice(), opts.sort); return x[0]; })();
    if (!m) return null;
    const before = clone(m); this._apply(m, clone(upd));
    return opts.returnDocument === 'after' ? clone(m) : before;
  }
  async deleteOne(filter) { const m = this._match(filter)[0]; if (m) this.docs.splice(this.docs.indexOf(m), 1); return { deletedCount: m ? 1 : 0 }; }
  async deleteMany(filter) { const m = new Set(this._match(filter)); this.docs = this.docs.filter((d) => !m.has(d)); return { deletedCount: m.size }; }
  async countDocuments(filter, opts = {}) { const n = this._match(filter).length; return opts.limit ? Math.min(n, opts.limit) : n; }
  async estimatedDocumentCount() { return this.docs.length; }
  async distinct(field, filter) { return [...new Set(this._match(filter).map((d) => getPath(d, field)).filter((v) => v !== undefined))]; }
  async createIndex() { return 'ok'; }
  aggregate(pipeline) { const out = new Aggregator(pipeline).run(this.docs.map(clone)); return { toArray: async () => out }; }
  async bulkWrite(ops) {
    let upserted = 0; let modified = 0;
    for (const op of ops) { const o = op.updateOne; const r = await this._updateOne(o.filter, o.update, { upsert: o.upsert }); if (r.upserted) upserted += 1; modified += r.modified; }
    return { upsertedCount: upserted, modifiedCount: modified };
  }
}

class FakeDb {
  constructor() { this.cols = new Map(); }
  collection(name) { if (!this.cols.has(name)) this.cols.set(name, new Collection(name)); return this.cols.get(name); }
}

module.exports = { FakeDb, ObjectId };
