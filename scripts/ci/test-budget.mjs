import { execFileSync } from 'node:child_process'
import { globSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'

process.chdir(fileURLToPath(new URL('../../', import.meta.url)))

// Count Node cases and their subtests without starting their test Workers.
// A loop around test registration contributes one case per literal array entry.
function nodeTests(pattern) {
  return globSync(pattern).reduce((total, file) => {
    const source = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true)
    let count = 0
    function visit(node) {
      if (ts.isCallExpression(node)) {
        const callee = node.expression.getText(source)
        if (/^(?:(?:test|it)(?:\.(?:test|skip|only|todo))?|t\.test)$/.test(callee)) {
          let cases = 1
          for (let parent = node.parent; parent; parent = parent.parent) {
            if (!ts.isIterationStatement(parent, false)) continue
            if (!ts.isForOfStatement(parent) || !ts.isArrayLiteralExpression(parent.expression) ||
                parent.expression.elements.some(ts.isSpreadElement)) {
              throw new Error(`Cannot count dynamic test registration in ${file}`)
            }
            cases *= parent.expression.elements.length
          }
          count += cases
        }
      }
      ts.forEachChild(node, visit)
    }
    visit(source)
    return total + count
  }, 0)
}

const playwright = fileURLToPath(import.meta.resolve('@playwright/test/cli'))
const listing = JSON.parse(execFileSync(process.execPath, [
  playwright, 'test', '--config', 'tests/browser/playwright.config.ts', '--list', '--reporter=json',
], { encoding: 'utf8' }))
function browserTests(suites) {
  return suites.reduce((count, suite) => count +
    (suite.specs ?? []).reduce((sum, spec) => sum + spec.tests.length, 0) +
    browserTests(suite.suites ?? []), 0)
}
const counts = {
  api: nodeTests('tests/api/*.test.mjs'),
  site: nodeTests('tests/site/*.test.mjs'),
  browser: browserTests(listing.suites),
  standalone: 2, // Verify runs tests/email-link.mjs and tests/portable.mjs directly.
}
const count = Object.values(counts).reduce((sum, cases) => sum + cases, 0)
console.log(JSON.stringify({ count, ...counts }))

if (process.argv.includes('--check')) {
  const budget = JSON.parse(readFileSync('test-budget.json', 'utf8'))
  if (!Number.isInteger(budget.cap) || budget.cap < 1 || budget.cap > 200 || count > budget.cap || count !== budget.count) {
    console.error(`Counted ${count} tests. test-budget.json must record this count and a cap no higher than 200.`)
    process.exitCode = 1
  }
}
