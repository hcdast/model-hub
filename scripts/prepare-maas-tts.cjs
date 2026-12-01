/** Offline preparation only; prices are Portal credits per Unicode character. */
const fs = require('node:fs');
const path = require('node:path');
require('ts-node').register({ transpileOnly: true, project: path.join(__dirname, '../tsconfig.json') });
const { validateModelContract } = require('../src/common/utils/model-contract');
const { ModelConfigValidator } = require('../src/admin/utils/model-config-validator');

function prepare(prices) {
  const contract = JSON.parse(fs.readFileSync(path.join(__dirname, '../src/common/fixtures/minimax-speech28-hd-maas.contract.json'), 'utf8'));
  if (prices !== undefined) contract.unit_price_map = prices;
  const validation = ModelConfigValidator.validateConfig(contract);
  const errors = [...validation.errors.map(e => e.message), ...validateModelContract(contract)];
  if (errors.length) throw new Error(errors.join('; '));
  return { contract, ready: prices !== undefined, reason: prices === undefined ? 'Missing verified unit_price_map in credits per Unicode character' : undefined };
}

if (require.main === module) {
  try {
    const args = process.argv.slice(2), value = name => { const i = args.indexOf(name); return i < 0 ? undefined : args[i + 1]; };
    const result = prepare(value('--pricing') ? JSON.parse(fs.readFileSync(value('--pricing'), 'utf8')) : undefined);
    if (value('--out')) {
      if (!result.ready) throw new Error('--out requires --pricing with verified per-character prices');
      fs.writeFileSync(value('--out'), JSON.stringify(result.contract, null, 2) + '\n', { flag: 'wx' });
      console.log('Prepared a disabled MaaS HD configuration; review and enable through model configuration.');
    } else console.log(JSON.stringify(result, null, 2));
  } catch (e) { console.error(e.message); process.exitCode = 1; }
}
module.exports = { prepare };
