//! API-Schlüssel für den KI-Assistenten (Claude von Anthropic).
//! Der Schlüssel liegt im Schlüsselbund des Betriebssystems (macOS-Schlüsselbund, Windows-Anmeldeinformationen),
//! nie in der Datenbank, in Sicherungen oder im Quellcode.
const DIENST: &str = "NEOSS KI-Assistent";
const KONTO: &str = "anthropic-api-key";

fn eintrag() -> Result<keyring::Entry, String> {
  keyring::Entry::new(DIENST, KONTO).map_err(|e| format!("Schlüsselbund nicht verfügbar: {e}"))
}

/// Gespeicherten Schlüssel lesen (leer, wenn keiner hinterlegt ist)
#[tauri::command]
pub fn ki_schluessel_lesen() -> Result<String, String> {
  match eintrag()?.get_password() {
    Ok(s) => Ok(s),
    Err(keyring::Error::NoEntry) => Ok(String::new()),
    Err(e) => Err(e.to_string()),
  }
}

/// Schlüssel speichern; ein leerer Wert entfernt ihn
#[tauri::command]
pub fn ki_schluessel_setzen(wert: String) -> Result<(), String> {
  let w = wert.trim();
  let e = eintrag()?;
  if w.is_empty() {
    return match e.delete_credential() {
      Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
      Err(x) => Err(x.to_string()),
    };
  }
  e.set_password(w).map_err(|x| x.to_string())
}
