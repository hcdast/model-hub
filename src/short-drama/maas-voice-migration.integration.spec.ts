import { MongoMemoryServer } from 'mongodb-memory-server';
import { createConnection, Connection, Types } from 'mongoose';
import { mkdtemp, readFile } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';

const { replacement, migrate } = require('../../scripts/migrate-maas-tts.cjs');
const { prepare } = require('../../scripts/prepare-maas-tts.cjs');
const prices = { default: { unit_credit: 0.002, sale_unit_price: 0.00002, cost_unit_price: 0.00001 } };
describe('MiniMax voice migration to MaaS (isolated Mongo, no paid generation)', () => {
  let mongo: MongoMemoryServer, connection: Connection, backupDir: string;
  const source = () => ({ model_id: 'minimax/speech-2.8-hd/tts', model_name: '原配音', model_type: 'tts', provider: 'minimax', revision: 3,
    unit_price_map: prices, params: { text: { type: 'string', required: true } }, pricing: { usage_type: 'count', usage_param: 'text', usage_measure: 'characters' } });
  beforeAll(async () => {
    mongo = await MongoMemoryServer.create(); connection = await createConnection(mongo.getUri()).asPromise();
    backupDir = await mkdtemp(join(tmpdir(), 'maas-voice-migration-'));
  }, 60000);
  afterAll(async () => { await connection?.close(); await mongo?.stop(); });
  beforeEach(async () => {
    await connection.db!.collection('model_configs').deleteMany({}); await connection.db!.collection('provider_runtime_configs').deleteMany({});
    await connection.db!.collection('provider_runtime_configs').insertOne({ provider_name: 'akool-maas', enabled: true, base_url: 'https://fixture.invalid/api/v1' });
  });
  it('prepares a disabled contract without inventing a credit price and refuses non-character or tiered source prices', () => {
    expect(prepare()).toMatchObject({ ready: false, contract: { disabled: true } });
    expect(prepare().contract.unit_price_map).toBeUndefined();
    expect(() => replacement({ ...source(), pricing: undefined })).toThrow('per-character');
    expect(() => replacement({ ...source(), pricing: { usage_type: 'token' } })).toThrow('per-character');
    expect(() => replacement({ ...source(), unit_price_map: { ...prices, hd: prices.default } })).toThrow('Tiered');
    expect(() => replacement({ ...source(), unit_price_map: { default: { unit_credit: 0 } } })).toThrow();
    expect(replacement(source())).toMatchObject({ provider: 'akool-maas', disabled: false, unit_price_map: prices, pricing: source().pricing });
  });
  it('previews without writes, copies original prices, backs up and applies idempotently without touching the old provider or projects', async () => {
    const db = connection.db!, coll = db.collection('model_configs'), original = { ...source(), _id: new Types.ObjectId() };
    await coll.insertOne(original);
    const before = await coll.findOne({ _id: original._id });
    const preview = await migrate(db); expect(preview).toMatchObject({ action: 'insert', applied: false, perCharacterCredit: 0.002 });
    expect(await coll.countDocuments()).toBe(1);
    const backup = join(backupDir, 'insert.json');
    const result = await migrate(db, { apply: true, backupFile: backup });
    expect(result).toMatchObject({ applied: true, action: 'insert' });
    expect(JSON.parse(await readFile(backup, 'utf8')).source.model_id).toBe(original.model_id);
    expect(await coll.findOne({ _id: original._id })).toEqual(before);
    const target = await coll.findOne({ provider: 'akool-maas' }); expect(target).toMatchObject({ revision: 1, unit_price_map: prices, disabled: false });
    expect(await migrate(db, { apply: true })).toMatchObject({ action: 'unchanged', applied: false });
    expect(await coll.countDocuments()).toBe(2); expect(await db.collection('short_drama_projects').countDocuments()).toBe(0);
  });
  it('preserves target identity and display settings, increments revision and refuses unpublished drafts', async () => {
    const db = connection.db!, coll = db.collection('model_configs'); await coll.insertOne(source());
    const target = { ...replacement(source()), _id: new Types.ObjectId(), disabled: true, revision: 7, update_time: 123, icon: 'old-icon', sort: 21 };
    await coll.insertOne(target);
    expect(await migrate(db, { apply: true, backupFile: join(backupDir, 'update.json') })).toMatchObject({ action: 'update', applied: true });
    expect(await coll.findOne({ _id: target._id })).toMatchObject({ revision: 8, disabled: false, icon: 'old-icon', sort: 21, history: [{ revision: 7 }] });
    await coll.updateOne({ _id: target._id }, { $set: { draft: { model_name: '未发布' } } });
    await expect(migrate(db)).rejects.toThrow('unpublished draft');
  });
  it('refuses an ambiguous source or disabled MaaS runtime without writing the new configuration', async () => {
    const db = connection.db!, coll = db.collection('model_configs'); await coll.insertMany([source(), source()]);
    await expect(migrate(db)).rejects.toThrow('exactly one');
    const first = await coll.findOne({});
    await db.collection('provider_runtime_configs').updateOne({}, { $set: { enabled: false } });
    await expect(migrate(db, { sourceId: String(first!._id), apply: true, backupFile: join(backupDir, 'blocked.json') })).rejects.toThrow('runtime');
    expect(await coll.countDocuments({ provider: 'akool-maas' })).toBe(0);
  });
});
