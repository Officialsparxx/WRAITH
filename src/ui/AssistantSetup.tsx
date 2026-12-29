import { useEffect, useState } from 'react';
import { ArrowDownToLine, Clipboard, Sparkles } from 'lucide-react';
import { cliLocation } from '../native';
import { downloadFile } from './download';

type Props = { notify: (text: string, kind?: 'success' | 'error' | 'info') => void };
type Format = 'toml' | 'json';
const prompt =
  'Start with wraith_status and wraith_review. Explain where the data came from, identify missing channels and gaps, and suggest the next stationary check. Cite samples for any claims and flag what remains unknown.';

function validFile(path: string, log: boolean) {
  // Config examples are for a local drive or POSIX path. Never split on
  // spaces or interpret a path as a command, environment or shell fragment.
  return (
    /^(?:[A-Za-z]:[\\/]|\/(?!\/))/.test(path) &&
    !/["\p{Cc}]/u.test(path) &&
    (log ? /\.(?:json|ndjson|jsonl)$/i : /\.json$/i).test(path)
  );
}

export default function AssistantSetup({ notify }: Props) {
  const [cli, setCli] = useState<string | null>(null);
  const [format, setFormat] = useState<Format>('toml');
  const [source, setSource] = useState<'demo' | 'log' | 'none'>('demo');
  const custom = source === 'log';
  const [log, setLog] = useState('');
  const [emissions, setEmissions] = useState('');
  const statusPath = emissions.trim();
  const [discovery, setDiscovery] = useState('');
  const discoveryPath = discovery.trim();
  const [project, setProject] = useState('');
  const logPath = log.trim();
  const projectPath = project.trim();
  const issue =
    custom && !validFile(logPath, true)
      ? 'Enter the full local path to a WRAITH JSON or NDJSON log.'
      : discoveryPath && !validFile(discoveryPath, false)
        ? 'Enter the full local path to a WRAITH discovery JSON file.'
        : statusPath && !validFile(statusPath, false)
          ? 'Enter the full local path to a WRAITH emissions JSON file.'
          : projectPath && !validFile(projectPath, false)
            ? 'Enter the full local path to a synthetic project JSON file.'
            : '';
  useEffect(() => {
    let mounted = true;
    cliLocation()
      .then((value) => {
        if (mounted) setCli(value);
      })
      .catch(() => {
        /* Show manual setup instead. */
      });
    return () => {
      mounted = false;
    };
  }, []);
  const args = [
    'mcp',
    ...(custom ? ['--log', logPath] : source === 'demo' ? ['--demo-log'] : []),
    ...(projectPath ? ['--project', projectPath] : []),
    ...(statusPath ? ['--status', statusPath] : []),
    ...(discoveryPath ? ['--discovery', discoveryPath] : []),
  ];
  const command = cli ?? 'wraith';
  const config = issue
    ? ''
    : format === 'toml'
      ? [
          '[mcp_servers.wraith]',
          'command = ' + JSON.stringify(command),
          'args = ' + JSON.stringify(args),
          '',
        ].join('\n')
      : JSON.stringify({ mcpServers: { wraith: { command, args } } }, null, 2) + '\n';
  async function copy() {
    try {
      await navigator.clipboard.writeText(config);
      notify('Settings copied. Review them in your MCP client.', 'success');
    } catch {
      notify('Select the settings to copy them or download the snippet.', 'info');
    }
  }
  return (
    <section className="panel agent-interface assistant-setup" aria-label="Assistant connection">
      <div className="panel-head">
        <div className="agent-title">
          <Sparkles size={20} />
          <div>
            <h2>Connect an assistant</h2>
            <p>
              Use a local MCP client to explore a fixed snapshot. No port access or live control.
            </p>
          </div>
        </div>
        <span className="tag">READ-ONLY · STDIO</span>
      </div>
      <div className="agent-interface-grid">
        <div className="agent-contract">
          <div className="request-toolbar">
            <label htmlFor="mcp-source">Log to share</label>
            <select
              id="mcp-source"
              value={source}
              onChange={(event) => setSource(event.target.value as typeof source)}
            >
              <option value="demo">VPW demo with gaps</option>
              <option value="log">Saved diagnostic log</option>
              <option value="none">No log</option>
            </select>
          </div>
          {custom && (
            <label className="assistant-path">
              Log file
              <input
                type="text"
                value={log}
                autoComplete="off"
                spellCheck={false}
                placeholder="C:\Logs\session.ndjson"
                onChange={(e) => setLog(e.target.value)}
              />
            </label>
          )}
          <label className="assistant-path">
            Discovery JSON (optional)
            <input
              type="text"
              value={discovery}
              autoComplete="off"
              spellCheck={false}
              placeholder="No discovery shared"
              onChange={(e) => setDiscovery(e.target.value)}
            />
          </label>
          <label className="assistant-path">
            Emissions status JSON (optional)
            <input
              type="text"
              value={emissions}
              autoComplete="off"
              spellCheck={false}
              placeholder="No emissions report shared"
              onChange={(e) => setEmissions(e.target.value)}
            />
          </label>
          <label className="assistant-path">
            Synthetic project file (optional)
            <input
              type="text"
              value={project}
              autoComplete="off"
              spellCheck={false}
              placeholder="Use the built-in demonstration"
              onChange={(e) => setProject(e.target.value)}
            />
          </label>
          <p className="request-note">
            The server reads files once at startup. Export first and restart it to refresh. The
            assistant’s provider may receive the data it requests. Keep settings with personal paths
            private.
          </p>
          <div className="assistant-prompt">
            <strong>Try asking</strong>
            <p>
              {discoveryPath
                ? 'Start with wraith_status, wraith_discovery and wraith_channels. Explain which PIDs are available and what is still missing before backup. Treat any other files as independent.'
                : statusPath
                  ? 'Start with wraith_status and wraith_emissions. Explain the reported codes, missing evidence and incomplete monitors. Treat any log as independent until I confirm it belongs to the same vehicle.'
                  : source === 'none'
                    ? 'Start with wraith_status. Show me the synthetic project and explain the axes of one table. Ask before proposing any changes.'
                    : prompt}
            </p>
          </div>
        </div>
        <div className="agent-request">
          <div className="request-toolbar">
            <label htmlFor="mcp-format">Client settings</label>
            <select
              id="mcp-format"
              value={format}
              onChange={(e) => setFormat(e.target.value as Format)}
            >
              <option value="toml">Codex · TOML</option>
              <option value="json">mcpServers · JSON</option>
            </select>
          </div>
          {issue ? (
            <p className="assistant-warning" role="alert">
              {issue}
            </p>
          ) : (
            <textarea
              className="request-json"
              aria-label="MCP settings"
              value={config}
              spellCheck={false}
              readOnly
            />
          )}
          <div className="request-actions">
            <button className="button" onClick={copy} disabled={!!issue}>
              <Clipboard size={15} />
              Copy settings
            </button>
            <button
              className="text-button"
              disabled={!!issue}
              onClick={() =>
                downloadFile(
                  'wraith-mcp.' + format,
                  config,
                  format === 'json' ? 'application/json' : 'text/plain',
                )
              }
            >
              Download settings <ArrowDownToLine size={14} />
            </button>
          </div>
          <p className="request-note">
            {cli
              ? 'Check that the listed executable is your trusted WRAITH CLI.'
              : 'Replace “wraith” with the full path to the WRAITH CLI if it is outside your PATH.'}{' '}
            Merge this example into your client’s settings and reconnect. This screen never modifies
            your configuration.
          </p>
        </div>
      </div>
    </section>
  );
}
