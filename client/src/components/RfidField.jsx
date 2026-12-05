import { useEffect, useRef } from 'react';

import { useRfidReader } from '../hooks/useRfidReader';

const STATUS_TEXT = {
  idle: 'NOT SCANNING',
  listening: 'READY TO SCAN',
  connecting: 'CONNECTING...',
  connected: 'READER CONNECTED',
  error: 'PROBLEM',
};

/* The CSS names the green and amber badges differently from the states of
   the hook, so they are mapped here. */
const STATUS_CLASS = {
  idle: 'idle',
  listening: 'ready',
  connecting: 'connecting',
  connected: 'success',
  error: 'error',
};

/**
 * The RFID card field.
 *
 * The number can be read with a reader (a USB one that works like a keyboard,
 * or a serial one that the browser is allowed to open) or typed by hand.
 * The number that was read is handed to the caller with onChange.
 *
 * The card is never something somebody has to have: optional says so out
 * loud, and hint explains what to do when there is no card at hand.
 */
export default function RfidField({
  value,
  onChange,
  onScan,
  taken = false,
  enabled = true,
  optional = false,
  hint = '',
}) {
  const {
    uid,
    scans,
    status,
    message,
    canSerial,
    canNfc,
    nfcOn,
    connected,
    connectSerial,
    disconnect,
    startNfc,
    stopNfc,
    clear,
  } = useRfidReader({ enabled, onScan });

  // The parent may hand in a new function on every render (a form usually
  // does). Keeping the latest one in a ref means a card is still passed up
  // exactly once per scan instead of on every render, which would wipe the
  // "card saved" message the account page just showed.
  const onChangeRef = useRef(onChange);
  useEffect(() => {
    onChangeRef.current = onChange;
  }, [onChange]);

  // A card that was read goes straight into the form
  useEffect(() => {
    if (uid) onChangeRef.current(uid);
  }, [uid, scans]);

  const onKeyDown = (event) => {
    // The Enter key of a reader should not send the form
    if (event.key === 'Enter') event.preventDefault();
  };

  // A number that was typed by hand is checked when the field is left
  const onBlur = () => {
    if (value) onScan?.(value);
  };

  const empty = () => {
    clear();
    onChange('');
  };

  return (
    <div className={`rfid-field${taken ? ' is-taken' : ''}`}>
      <div className="rfid-head">
        <span className="rfid-label">
          RFID CARD / ID
          {optional && <span className="rfid-optional">OPTIONAL</span>}
        </span>
        <span className={`rfid-status rfid-status--${STATUS_CLASS[status] ?? 'idle'}`}>
          {STATUS_TEXT[status] ?? ''}
        </span>
      </div>

      <div className="rfid-row">
        <input
          type="text"
          name="rfid"
          value={value}
          onChange={(event) => onChange(event.target.value.toUpperCase())}
          onKeyDown={onKeyDown}
          onBlur={onBlur}
          placeholder="Scan or type the card"
          autoComplete="off"
          autoCapitalize="characters"
          spellCheck="false"
          data-rfid-input="true"
          className={value ? 'is-read' : ''}
        />
        {value && (
          <button type="button" className="rfid-clear" onClick={empty} aria-label="Clear the card number">
            x
          </button>
        )}
      </div>

      {optional && !value && !taken && hint && <p className="rfid-hint">{hint}</p>}

      <div className="rfid-foot">
        <p
          className={`rfid-message${
            !taken && typeof message === 'string' && message.startsWith('NFC stopped')
              ? ' rfid-message--stopped'
              : ''
          }`}
        >
          {taken ? 'This card is already registered.' : message}
        </p>

        {canSerial && enabled && (
          connected ? (
            <button type="button" className="rfid-link" onClick={disconnect}>
              Disconnect the reader
            </button>
          ) : (
            <button type="button" className="rfid-link rfid-link--serial" onClick={connectSerial}>
              Connect a reader
            </button>
          )
        )}

        {canNfc && enabled && (
          <button
            type="button"
            className={`rfid-link rfid-link--nfc${nfcOn ? ' rfid-link--nfc-stop' : ''}`}
            onClick={nfcOn ? stopNfc : startNfc}
          >
            {nfcOn ? 'Stop phone NFC' : 'Scan with phone NFC'}
          </button>
        )}
      </div>
    </div>
  );
}
