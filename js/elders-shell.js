import { requireEldersAdmin, logoutElders } from './elders-auth.js';

const navItems = [
  { label:'Dashboard', icon:'⌂', href:'./elders-admin.html', page:'elders-admin.html', key:'dashboard' },
  { label:'Pastor & Elder Records', icon:'▤', href:'./elders-admin.html#records', page:'elders-admin.html', key:'records' },
  { label:'Profile Reviews', icon:'◎', href:'./elders-reviews.html?tab=profiles', page:'elders-reviews.html', tab:'profiles', permission:'pastor_submissions' },
  { label:'Programme Reviews', icon:'◷', href:'./elders-reviews.html?tab=programmes', page:'elders-reviews.html', tab:'programmes', permission:'programmes' },
  { label:'Church Reports', icon:'▧', href:'./elders-reviews.html?tab=reports', page:'elders-reviews.html', tab:'reports', permission:'reports' },
  { label:'Gallery Reviews', icon:'▣', href:'./elders-reviews.html?tab=gallery', page:'elders-reviews.html', tab:'gallery', permission:'pastor_submissions' },
  { label:'Payments & Invoices', icon:'₦', href:'./elders-reviews.html?tab=payments', page:'elders-reviews.html', tab:'payments', permission:'payments' },
  { label:'Manage Administrators', icon:'♙', href:'./elders-manage-admins.html', page:'elders-manage-admins.html', permission:'manage_admins' },
  { label:'Activity History', icon:'◷', href:'./elders-manage-admins.html#audit', page:'elders-manage-admins.html', anchor:'audit', permission:'manage_admins' }
];
const $ = (s) => document.querySelector(s);
const page = location.pathname.split('/').pop() || 'elders-admin.html';
const tab = new URLSearchParams(location.search).get('tab') || 'profiles';
function allowed(item, admin) {
  return !item.permission || admin.role === 'super_admin' || admin.permissions?.[item.permission] === true;
}
function active(item) {
  if (item.page !== page) return false;
  if (item.tab) return item.tab === tab;
  if (item.anchor === 'audit') return location.hash === '#audit';
  if (item.key === 'records') return location.hash === '#records';
  if (item.key === 'dashboard') return !location.hash;
  return true;
}
function initDrawer() {
  const sidebar = $('#ea-sidebar'), overlay = $('#ea-overlay'), menu = $('#ea-menu');
  const close = () => { sidebar?.classList.remove('open'); overlay?.classList.remove('show'); menu?.setAttribute('aria-expanded','false'); };
  menu?.addEventListener('click', () => {
    const open = !sidebar.classList.contains('open');
    sidebar.classList.toggle('open', open); overlay.classList.toggle('show', open);
    menu.setAttribute('aria-expanded', String(open));
  });
  overlay?.addEventListener('click', close);
  sidebar?.querySelectorAll('a').forEach(a => a.addEventListener('click', close));
  document.addEventListener('keydown', e => { if (e.key === 'Escape') close(); });
}
requireEldersAdmin().then(admin => {
  if (!admin) return;
  const shell = $('#ea-layout');
  if (!shell) return;
  shell.hidden = false;
  const nav = $('#ea-nav');
  nav.innerHTML = navItems.filter(item => allowed(item, admin)).map(item =>
    '<a href="'+item.href+'" class="'+(active(item)?'active':'')+'" '+(active(item)?'aria-current="page"':'')+'><span class="ea-nav-icon" aria-hidden="true">'+item.icon+'</span><span>'+item.label+'</span></a>'
  ).join('');
  $('#ea-identity').textContent = admin.email || 'Authorised administrator';
  const pageTitles = { profiles:'Profile Reviews', programmes:'Programme Reviews', reports:'Church Reports', gallery:'Gallery Reviews', payments:'Payments & Invoices' };
  const pageTitle = page === 'elders-reviews.html'
    ? (pageTitles[tab] || 'Review Centre')
    : page === 'elders-manage-admins.html'
      ? (location.hash === '#audit' ? 'Administrator Activity' : 'Manage Administrators')
      : (location.hash === '#records' ? 'Pastor & Elder Records' : 'Administration Dashboard');
  $('#ea-role').textContent = pageTitle;
  $('#ea-logout').addEventListener('click', logoutElders);
  $('#ea-logout-side')?.addEventListener('click', logoutElders);
  initDrawer();
}).catch(() => location.replace('./elders-login.html'));
