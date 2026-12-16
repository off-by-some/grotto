const channels = ['red', 'green', 'blue'];
const swatch = document.querySelector('#swatch');
const hexOutput = document.querySelector('#hex');
const status = document.querySelector('#status');

function updateColor() {
  const values = Object.fromEntries(
    channels.map((channel) => {
      const value = Number(document.querySelector(`#${channel}`).value);
      document.querySelector(`#${channel}-value`).value = String(value);
      return [channel, value];
    }),
  );
  const hex = `#${channels.map((channel) => values[channel].toString(16).padStart(2, '0')).join('')}`.toUpperCase();

  swatch.style.backgroundColor = hex;
  hexOutput.value = hex;
  hexOutput.textContent = hex;
  status.textContent = '';
}

for (const channel of channels) {
  document.querySelector(`#${channel}`).addEventListener('input', updateColor);
}

document.querySelector('#copy').addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText(hexOutput.value);
    status.textContent = 'Copied!';
  } catch {
    status.textContent = 'Clipboard access is unavailable in this browser.';
  }
});

updateColor();
