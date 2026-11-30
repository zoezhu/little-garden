// Read-only package inspection CLI. Importing it does not create reports.
const fs = require('node:fs');
const path = require('node:path');
const { runtimeAssets } = require('../lib/artwork-files.cjs');
const { inspectPackage } = require('../lib/package-inspection.cjs');
const { qaDirectory } = require('../lib/release-paths.cjs');

const root = path.resolve(__dirname, '../..');

function main(args = process.argv.slice(2)) {
  if (args.length > 1 || (args.length && !args[0].startsWith('--archive=')))
    throw Error('Usage: node scripts/qa/package-contents-qa.cjs [--archive=/absolute/app.asar]');
  const archive = args.length ? args[0].slice('--archive='.length) : undefined;
  if (archive !== undefined && !path.isAbsolute(archive))
    throw Error('--archive must be an absolute path');
  const reportPath = qaDirectory(root, 'package-size', 'contents.json');
  let report;
  try {
    report = inspectPackage({ archive });
  } catch (error) {
    report = { passed: false, checkedAt: new Date().toISOString(), archive, error: error.message };
    throw error;
  } finally {
    fs.mkdirSync(path.dirname(reportPath), { recursive: true });
    fs.writeFileSync(reportPath, JSON.stringify(report, null, 2) + '\n');
  }
  console.log(JSON.stringify({ passed: true, report: reportPath, ...report.totals }, null, 2));
  return report;
}

if (require.main === module) {
  try {
    main();
  } catch (error) {
    console.error(error.stack || error);
    process.exitCode = 1;
  }
}

module.exports = { runtimeAssets, inspectPackage, main };
