'use strict';
/** Runs the stubbed unit tests: `npm run compile && node frontend/test/run.js`. */
const files = ['diagnostics.test.js', 'monitor.test.js', 'inspector.test.js', 'inspector-controller.test.js', 'auth.test.js', 'auth-service.test.js', 'parameters.test.js', 'compare.test.js', 'target.test.js', 'agent.test.js', 'collapse.test.js', 'config.test.js'];
(async () => {
    let failed = 0;
    for (const file of files) {
        for (const [name, fn] of require('./' + file)) {
            try { await fn(); console.log('PASS  ' + name); }
            catch (err) { failed++; console.log('FAIL  ' + name + '\n      ' + (err && err.stack || err)); }
        }
    }
    console.log(failed ? `\n${failed} failed` : '\nall passed');
    process.exit(failed ? 1 : 0);
})();
