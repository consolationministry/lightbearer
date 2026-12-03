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
  title.textContent = name ? 'Thank you, ' + name : 'Registration received';
  copy.textContent = 'Your ' + office.toLowerCase() + ' registration for ' + (receipt.church || 'your church') +
    ' has reached the church office. It will be reviewed, and you will appear in the Connect With Our Pastors directory once it is published.';
  refValue.textContent = receipt.reference;
  try { sessionStorage.removeItem('lb-pastor-receipt'); } catch { /* private mode */ }
} else {
  refBox.hidden = true;
  copy.textContent = 'If you have just submitted a registration, it has reached the church office and will be reviewed before publication. Register again to see a reference number for your submission.';
}
