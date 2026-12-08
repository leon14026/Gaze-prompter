import './styles.css';
import { mountApp } from './app';
import { mountAudience } from './audience';

const root = document.getElementById('app');
if (!root) throw new Error('Missing #app element');

if (new URLSearchParams(window.location.search).has('audience')) mountAudience(root);
else mountApp(root);
