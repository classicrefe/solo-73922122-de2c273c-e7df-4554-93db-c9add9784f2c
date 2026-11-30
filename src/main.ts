import { mountApp } from './app';
import './style.css';

const container = document.querySelector<HTMLDivElement>('#app');
if (!container) {
  throw new Error('缺少 #app 挂载点');
}
mountApp(container);
