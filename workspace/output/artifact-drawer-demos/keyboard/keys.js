const notes = [["Do","C4",261.63],["Re","D4",293.66],["Mi","E4",329.63],["Sol","G4",392],["La","A4",440]];
const keys = document.querySelector(".keys");
let audio;
for (const [syllable, pitch, hz] of notes) {
  const button = document.createElement("button");
  button.type = "button";
  button.textContent = syllable;
  button.setAttribute("aria-pressed", String(pitch === "C4"));
  button.addEventListener("click", async () => {
    for (const key of keys.children) key.setAttribute("aria-pressed", String(key === button));
    document.querySelector("#pitch").textContent = pitch;
    document.querySelector("#frequency").textContent = hz.toFixed(2) + " Hz";
    audio ??= new AudioContext();
    await audio.resume();
    const voice = audio.createOscillator(), volume = audio.createGain(), now = audio.currentTime;
    voice.frequency.value = hz;
    volume.gain.setValueAtTime(.001,now);
    volume.gain.exponentialRampToValueAtTime(.18,now+.025);
    volume.gain.exponentialRampToValueAtTime(.001,now+.52);
    voice.connect(volume).connect(audio.destination);
    voice.start(now);
    voice.stop(now+.54);
  });
  keys.append(button);
}
