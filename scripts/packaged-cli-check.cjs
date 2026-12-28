// Starts the terminal command `kairos` the way an installed Windows app has it: kairos.cmd beside Kairos.exe, everything
// else under resources\backend, called from a folder with files of the same names as the client's and Python's own.
// Used by verify-packaged-app.cjs on the real package, and by test_cli_launchers.py.
//   node scripts/packaged-cli-check.cjs <backend folder>
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

function checkTerminalCommand(backendDir) {
  const wanted = 'kairos ' + /__version__ = "([^"]+)"/.exec(fs.readFileSync(path.join(backendDir, 'cli', 'kairos_cli', '__init__.py'), 'utf8'))[1];
  const top = fs.mkdtempSync(path.join(os.tmpdir(), 'kairos-command-'));
  const install = path.join(top, 'Kairos app'), person = path.join(top, 'person'), link = path.join(install, 'resources');
  try {
    fs.mkdirSync(link, { recursive: true }); fs.mkdirSync(path.join(person, 'kairos_cli'), { recursive: true });
    fs.copyFileSync(path.join(backendDir, 'cli', 'kairos.cmd'), path.join(install, 'kairos.cmd'));
    fs.symlinkSync(backendDir, path.join(link, 'backend'), 'junction');
    for (const name of ['argparse.py', 'sitecustomize.py', 'start.py', 'kairos_cli/__init__.py', 'kairos_cli/__main__.py', 'kairos_cli/main.py']) {
      fs.writeFileSync(path.join(person, name), 'print("from the wrong folder")\n');
    }
    const env = { ...process.env, PATH: install + ';' + process.env.PATH };
    for (const name of Object.keys(env)) if (/^(KAIROS_PYTHON|PYTHON.*)$/i.test(name) || (name !== 'PATH' && /^path$/i.test(name))) delete env[name];
    for (const command of ['kairos --version', '"kairos" --version']) {
      const done = spawnSync('cmd.exe', ['/d', '/s', '/c', `"${command}"`], { cwd: person, env, encoding: 'utf8', timeout: 60000, windowsVerbatimArguments: true });
      if (done.status !== 0 || done.stdout.trim() !== wanted) {
        throw new Error(`the terminal command does not start: ${command}\n${done.stdout || ''}${done.stderr || ''}`);
      }
    }
    return wanted;
  } finally {
    try { fs.unlinkSync(path.join(link, 'backend')); } catch { /* not made */ }   // the link only, never what it leads to
    if (!fs.existsSync(path.join(link, 'backend'))) fs.rmSync(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}

module.exports = { checkTerminalCommand };
if (require.main === module) console.log('terminal command OK (' + checkTerminalCommand(path.resolve(process.argv[2])) + ')');
