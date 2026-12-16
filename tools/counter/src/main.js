const countOutput = document.querySelector('#count');
let count = 0;

function renderCount() {
  countOutput.value = String(count);
  countOutput.textContent = String(count);
}

document.querySelector('#increment').addEventListener('click', () => {
  count += 1;
  renderCount();
});

document.querySelector('#decrement').addEventListener('click', () => {
  count -= 1;
  renderCount();
});

document.querySelector('#reset').addEventListener('click', () => {
  count = 0;
  renderCount();
});
