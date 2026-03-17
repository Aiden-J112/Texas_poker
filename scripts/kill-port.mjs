import { execSync } from 'node:child_process';

const ports = process.argv
  .slice(2)
  .map(value => Number.parseInt(value, 10))
  .filter(port => Number.isInteger(port) && port > 0 && port < 65536);

if (ports.length === 0) {
  console.error('Usage: node scripts/kill-port.mjs <port...>');
  process.exit(1);
}

const parsePortFromAddress = (address) => {
  const separatorIndex = address.lastIndexOf(':');
  if (separatorIndex === -1) return Number.NaN;
  return Number.parseInt(address.slice(separatorIndex + 1), 10);
};

const getWindowsListeningPids = (port) => {
  const output = execSync('netstat -ano -p tcp', { encoding: 'utf8' });
  const pids = new Set();

  for (const line of output.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed.startsWith('TCP')) continue;

    const parts = trimmed.split(/\s+/);
    if (parts.length < 5) continue;

    const localAddress = parts[1];
    const state = parts[3]?.toUpperCase();
    const pid = Number.parseInt(parts[4], 10);
    if (state !== 'LISTENING' || !Number.isInteger(pid)) continue;
    if (parsePortFromAddress(localAddress) === port) {
      pids.add(pid);
    }
  }

  return [...pids];
};

const getUnixListeningPids = (port) => {
  try {
    const output = execSync(`lsof -ti tcp:${port} -sTCP:LISTEN`, { encoding: 'utf8' });
    return output
      .split(/\r?\n/)
      .map(line => Number.parseInt(line.trim(), 10))
      .filter(pid => Number.isInteger(pid));
  } catch {
    return [];
  }
};

const killPid = (pid) => {
  if (!Number.isInteger(pid) || pid <= 0 || pid === process.pid) return false;
  try {
    if (process.platform === 'win32') {
      execSync(`taskkill /PID ${pid} /F`, { stdio: 'ignore' });
    } else {
      process.kill(pid, 'SIGTERM');
    }
    return true;
  } catch {
    return false;
  }
};

for (const port of ports) {
  const listeningPids = process.platform === 'win32'
    ? getWindowsListeningPids(port)
    : getUnixListeningPids(port);

  if (listeningPids.length === 0) {
    console.log(`[kill-port] port ${port} is already free`);
    continue;
  }

  let killedCount = 0;
  for (const pid of listeningPids) {
    if (killPid(pid)) {
      killedCount += 1;
    }
  }

  if (killedCount > 0) {
    console.log(`[kill-port] cleared port ${port}, killed ${killedCount} process(es)`);
  } else {
    console.log(`[kill-port] found process on port ${port}, but could not kill it`);
  }
}
