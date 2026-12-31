import { createRoot } from 'react-dom/client';
import { QuantzEditorRoot } from '@quantz/editor';
import '@quantz/editor/styles.css';

// The shared editor detects the desktop runtime through window.__TAURI_INTERNALS__
// and routes file system, terminal, credential and window calls to the Rust backend.
const container = document.getElementById('root');
if (!container) throw new Error('Quantz: #root element is missing');

createRoot(container).render(<QuantzEditorRoot />);
