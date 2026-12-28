import { execFile } from 'node:child_process';

export type ExecuteResult = { status: number; stdout: string; stderr: string };

/**
 * Run a program to its end, whatever its exit status. Unlike `spawnSync`, this
 * lets other tests in the same file go on meanwhile. Rejects only when the
 * program did not start or was killed.
 */
export function execute(
  command: string,
  args: string[],
  options: { cwd?: string; env?: NodeJS.ProcessEnv } = {}
): Promise<ExecuteResult> {
  return new Promise((resolve, reject) => {
    const child = execFile(command, args, options, (error, stdout, stderr) => {
      if (child.exitCode === null) reject(error);
      else resolve({ status: child.exitCode, stdout, stderr });
    });
  });
}
