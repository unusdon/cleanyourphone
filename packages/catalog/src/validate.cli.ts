/**
 * Catalog gate. Runs in CI on every push and pull request; a non-zero exit
 * blocks the merge. Contributors see every problem in their diff at once.
 */
import { loadCatalogFiles, loadProtectedList } from './load.ts';
import { validateCatalog } from './validate.ts';

const files = loadCatalogFiles();
const problems = validateCatalog(files, loadProtectedList());
const entryCount = files.reduce((total, file) => total + file.data.entries.length, 0);

if (problems.length === 0) {
  console.log(`catalog ok — ${entryCount} entries across ${files.length} files`);
  process.exit(0);
}

console.error(`catalog has ${problems.length} problem(s):\n`);
for (const problem of problems) {
  const where = problem.entry ? `${problem.file} › ${problem.entry}` : problem.file;
  console.error(`  [${problem.code}] ${where}\n      ${problem.message}`);
}
process.exit(1);
