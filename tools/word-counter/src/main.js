const textInput = document.querySelector('#text');

function updateCounts() {
  const text = textInput.value;
  const trimmedText = text.trim();
  const words = trimmedText ? trimmedText.split(/\s+/u).length : 0;
  const sentences = (text.match(/[.!?]+(?=\s|$)/gu) ?? []).length;

  document.querySelector('#words').value = String(words);
  document.querySelector('#characters').value = String(text.length);
  document.querySelector('#sentences').value = String(sentences);
}

textInput.addEventListener('input', updateCounts);
updateCounts();
