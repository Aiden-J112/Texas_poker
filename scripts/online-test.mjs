import { spawn, spawnSync } from 'node:child_process';

const npmCommand = process.platform === 'win32' ? 'npm.cmd' : 'npm';
const children = new Map();
let shuttingDown = false;

const runBlocking = (args) => {
  const result = spawnSync(npmCommand, args, {
    stdio: 'inherit',
    shell: false
  });
  if (result.status !== 0) {
    process.exit(result.status ?? 1);
  }
};

const killProcessTree = (pid) => {
  if (!pid || pid <= 0) return;
  if (process.platform === 'win32') {
    spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore' });
    return;
  }
  try {
    process.kill(pid, 'SIGTERM');
  } catch {
    // ignore
  }
};

const stopAllChildren = () => {
  for (const child of children.values()) {
    killProcessTree(child.pid);
  }
};

const startTask = (name, args) => {
  const child = spawn(npmCommand, args, {
    stdio: ['inherit', 'pipe', 'pipe'],
    shell: false
  });
  children.set(name, child);

  child.stdout.on('data', chunk => {
    process.stdout.write(`[${name}] ${chunk}`);
  });

  child.stderr.on('data', chunk => {
    process.stderr.write(`[${name}] ${chunk}`);
  });

  child.on('exit', (code, signal) => {
    children.delete(name);
    if (shuttingDown) return;

    const normalizedCode = code ?? (signal ? 1 : 0);
    if (normalizedCode !== 0) {
      shuttingDown = true;
      console.error(`[${name}] exited with code ${normalizedCode}`);
      stopAllChildren();
      process.exit(normalizedCode);
    }
  });

  return child;
};

const handleSignal = () => {
  if (shuttingDown) return;
  shuttingDown = true;
  stopAllChildren();
  process.exit(0);
};

process.on('SIGINT', handleSignal);
process.on('SIGTERM', handleSignal);

runBlocking(['run', 'clean:ports']);
startTask('server', ['run', 'server:dev']);
startTask('client', ['run', 'dev:online']);
