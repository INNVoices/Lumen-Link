import {execFileSync} from 'node:child_process';
import {writeFileSync} from 'node:fs';
import path from 'node:path';

export function setupLocalOrigin(project, origin) {
  execFileSync('git', ['init', '--bare', '-q', '-b', 'main', origin]);
  execFileSync('git', ['remote', 'add', 'origin', origin], {cwd: project});
  writeFileSync(path.join(project, 'receipt.txt'), 'synthetic workflow completed\n');
}

// One scripted assistant reply is unlocked by each delivered receipt.
export const workflowSteps = [
    {call: {name: 'upstream_call_read', args: {server: 'agent_bridge', tool: 'bridge_status', arguments: {}}}},
    {call: {name: 'upstream_call_write', args: {server: 'agent_bridge', tool: 'register_agent', arguments: {agent_id: 'workflow-fixture', display_name: 'Workflow fixture', client: 'harness'}}}},
    {call: {name: 'upstream_call_read', args: {server: 'agent_bridge', tool: 'next_tasks', arguments: {limit: 1}}}},
    {call: {name: 'upstream_call_write', args: {server: 'agent_bridge', tool: 'claim_task', arguments: {task_id: 'MOCK-1', title: 'Synthetic task'}}}},
    {call: {name: 'git_commit', args: {message: 'fixture: record completed workflow', paths: ['receipt.txt']}}},
    {call: {name: 'git_push', args: {remote: 'origin', branch: 'main'}}},
    {call: {name: 'upstream_call_write', args: {server: 'agent_bridge', tool: 'update_task', arguments: {task_id: 'MOCK-1', status: 'done', generation: 'g-1'}}}},
    {text: 'S13 DONE'}];
