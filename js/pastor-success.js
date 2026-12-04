import { positionLabel } from './pastor-format.js';

const title = document.querySelector('#success-title');
const copy = document.querySelector('#success-copy');
const refBox = document.querySelector('#success-ref');
const refValue = document.querySelector('#success-reference');

let receipt = null;
try {
  receipt = JSON.parse(sessionStorage.getItem('lb-pastor-receipt') || 'null');
} catch {
  receipt = null;
}

if (receipt && receipt.reference) {
  const name = String(receipt.name || '').trim();
  const office = positionLabel(receipt.position);
  title.textContent = name ? 'Registration successful, ' + name : 'Registration successful!';
  copy.textContent = 'Your ' + office.toLowerCase() + ' registration for ' + (receipt.church || 'your church') +
    ' has been received and is with the church office for review. Your Pastor Portal login is ready: sign in with ' +
    (receipt.email ? receipt.email + ' or your surname ' + (receipt.surname || '') : 'your email address or surname') +
    ' and the password you just created.';
  refValue.textContent = receipt.reference;

  const loginButton = document.querySelector('#portal-login-link') || document.querySelector('a[href="./pastor-login.html"]');
  if (loginButton) {
    if (receipt.signed_in) {
      loginButton.textContent = 'Open my Pastor Portal';
      loginButton.href = './pastor-dashboard.html';
    } else if (receipt.email) {
      loginButton.href = './pastor-login.html?email=' + encodeURIComponent(receipt.email);
    }
  }
  try { sessionStorage.removeItem('lb-pastor-receipt'); } catch { /* private mode */ }
} else {
  refBox.hidden = true;
  copy.textContent = 'If you have just submitted a registration, it has reached the church office and will be reviewed before publication. Register again to see a reference number for your submission.';
}
