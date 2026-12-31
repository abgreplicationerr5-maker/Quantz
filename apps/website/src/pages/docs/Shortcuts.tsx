import { DocHeader, DocSection } from './DocHeader';

interface Shortcut {
  action: string;
  win: string;
  mac: string;
}

const groups: Array<{ title: string; rows: Shortcut[] }> = [
  {
    title: 'General',
    rows: [
      { action: 'Command palette', win: 'Ctrl+Shift+P', mac: 'Cmd+Shift+P' },
      { action: 'Quick open file', win: 'Ctrl+P', mac: 'Cmd+P' },
      { action: 'Open settings', win: 'Ctrl+,', mac: 'Cmd+,' },
      { action: 'Toggle left sidebar', win: 'Ctrl+B', mac: 'Cmd+B' },
      { action: 'Toggle bottom panel', win: 'Ctrl+J', mac: 'Cmd+J' },
      { action: 'Toggle AI panel', win: 'Ctrl+Alt+B', mac: 'Cmd+Option+B' },
      { action: 'Save file', win: 'Ctrl+S', mac: 'Cmd+S' },
    ],
  },
  {
    title: 'Editor and inline AI',
    rows: [
      { action: 'Inline edit with AI', win: 'Ctrl+K', mac: 'Cmd+K' },
      { action: 'Accept inline suggestion', win: 'Tab', mac: 'Tab' },
      { action: 'Accept next word of suggestion', win: 'Ctrl+Right', mac: 'Cmd+Right' },
      { action: 'Dismiss suggestion', win: 'Esc', mac: 'Esc' },
      { action: 'Trigger suggestions', win: 'Ctrl+Space', mac: 'Ctrl+Space' },
      { action: 'Quick fix / code actions', win: 'Ctrl+.', mac: 'Cmd+.' },
      { action: 'Rename symbol', win: 'F2', mac: 'F2' },
      { action: 'Go to definition', win: 'F12', mac: 'F12' },
      { action: 'Peek definition', win: 'Alt+F12', mac: 'Option+F12' },
      { action: 'Find references', win: 'Shift+F12', mac: 'Shift+F12' },
      { action: 'Format document', win: 'Shift+Alt+F', mac: 'Shift+Option+F' },
      { action: 'Add cursor above / below', win: 'Ctrl+Alt+Up / Down', mac: 'Cmd+Option+Up / Down' },
      { action: 'Select next occurrence', win: 'Ctrl+D', mac: 'Cmd+D' },
      { action: 'Column selection', win: 'Shift+Alt+drag', mac: 'Shift+Option+drag' },
      { action: 'Toggle comment', win: 'Ctrl+/', mac: 'Cmd+/' },
      { action: 'Search in files', win: 'Ctrl+Shift+F', mac: 'Cmd+Shift+F' },
    ],
  },
  {
    title: 'AI chat',
    rows: [
      { action: 'Send message', win: 'Enter', mac: 'Enter' },
      { action: 'New line in message', win: 'Shift+Enter', mac: 'Shift+Enter' },
      { action: 'Stop generation', win: 'Composer stop button', mac: 'Composer stop button' },
      { action: 'Reference a file', win: 'Type @ in composer', mac: 'Type @ in composer' },
    ],
  },
  {
    title: 'Terminal',
    rows: [
      { action: 'Toggle terminal', win: 'Ctrl+`', mac: 'Cmd+`' },
      { action: 'New terminal', win: 'Ctrl+Shift+`', mac: 'Cmd+Shift+`' },
      { action: 'Search terminal output', win: 'Ctrl+F', mac: 'Cmd+F' },
    ],
  },
  {
    title: 'Run and debug',
    rows: [
      { action: 'Start or continue', win: 'F5', mac: 'F5' },
      { action: 'Stop', win: 'Shift+F5', mac: 'Shift+F5' },
      { action: 'Toggle breakpoint', win: 'F9', mac: 'F9' },
      { action: 'Step over', win: 'F10', mac: 'F10' },
      { action: 'Step into', win: 'F11', mac: 'F11' },
      { action: 'Step out', win: 'Shift+F11', mac: 'Shift+F11' },
    ],
  },
];

export function Shortcuts() {
  return (
    <article>
      <DocHeader
        title="Keyboard shortcuts"
        description="Default keybindings for Quantz on Windows, Linux and macOS. Every shortcut can be changed in Settings → Keyboard shortcuts, and shortcut profiles can be imported or exported."
      />

      {groups.map((group) => (
        <DocSection key={group.title} title={group.title}>
          <table>
            <thead>
              <tr>
                <th>Action</th>
                <th>Windows / Linux</th>
                <th>macOS</th>
              </tr>
            </thead>
            <tbody>
              {group.rows.map((row) => (
                <tr key={row.action}>
                  <td className="text-ink">{row.action}</td>
                  <td className="whitespace-nowrap font-mono text-[12px]">{row.win}</td>
                  <td className="whitespace-nowrap font-mono text-[12px]">{row.mac}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </DocSection>
      ))}

      <DocSection title="Notes">
        <ul>
          <li>Browsers reserve some key combinations (for example opening a new tab or address bar). When the browser takes a shortcut, use the command palette or the on-screen control instead, or change the binding in the shortcut editor.</li>
          <li>On macOS, <code>Option</code> is the same key as <code>Alt</code>.</li>
          <li>Inside the editor, Monaco&apos;s own keybindings apply for cursor movement, selection, folding and multi-cursor editing.</li>
          <li>Terminal shortcuts apply while a terminal has focus; when the editor has focus, those keys go to the editor.</li>
        </ul>
      </DocSection>
    </article>
  );
}
