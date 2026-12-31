import { createRoot } from 'react-dom/client';
import { QuantzEditorRoot } from '@quantz/editor';
import '@quantz/editor/styles.css';

const container = document.getElementById('root');
if (!container) throw new Error('Quantz: #root element is missing');

createRoot(container).render(<QuantzEditorRoot />);
