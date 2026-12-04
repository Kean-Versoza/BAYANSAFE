import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import PasswordChecklist from '../components/PasswordChecklist';
import GoogleSignIn from '../components/GoogleSignIn';
import RfidField from '../components/RfidField';
import { describePasswordProblem } from '@shared/password';
import { FORM_LOADER_MS, paintFormContents } from '../lib/skeleton';

const EMPTY_MESSAGE = { type: '', text: '' };

/** Registration view: the big trigger button and the account card. */
export default function RegistrationSection({ pageMode = false }) {
  const [open, setOpen] = useState(pageMode);
  const [loading, setLoading] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const [password, setPassword] = useState('');
  const [passwordFocused, setPasswordFocused] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [googleBusy, setGoogleBusy] = useState(false);
  const [acceptedTerms, setAcceptedTerms] = useState(false);
  const [readTerms, setReadTerms] = useState(false);
  const [readPrivacy, setReadPrivacy] = useState(false);
  const [rfid, setRfid] = useState('');
  const [message, setMessage] = useState(EMPTY_MESSAGE);

  const formRef = useRef(null);
  const overlayRef = useRef(null);
  const wasLoading = useRef(false);

  // Measure the real form and paint the skeleton boxes over it
  useLayoutEffect(() => {
    if (!loading) return;
    const form = formRef.current;
    const overlay = overlayRef.current;
    if (!form || !overlay) return;

    const rect = form.getBoundingClientRect();
    overlay.style.left = `${-form.clientLeft}px`;
    overlay.style.top = `${-form.clientTop}px`;
    overlay.style.width = `${rect.width}px`;
    overlay.style.height = `${rect.height}px`;
    overlay.style.borderRadius = getComputedStyle(form).borderRadius;

    paintFormContents(overlay, { x: rect.left, y: rect.top }, form);
  }, [loading]);

  // The skeleton only lives for FORM_LOADER_MS, then the real form appears
  useEffect(() => {
    if (!loading) return undefined;
    const timer = window.setTimeout(() => setLoading(false), FORM_LOADER_MS);
    return () => window.clearTimeout(timer);
  }, [loading]);

  // Focus the first field once the form becomes visible again
  useEffect(() => {
    if (wasLoading.current && !loading) {
      formRef.current?.querySelector('input')?.focus({ preventScroll: true });
    }
    wasLoading.current = loading;
  }, [loading]);

  const openForm = () => {
    setOpen(true);
    setMessage(EMPTY_MESSAGE);
    if (FORM_LOADER_MS > 0) setLoading(true);
  };

  const handleSubmit = async (event) => {
    event.preventDefault();
    if (submitting) return;

    // The browser also disables the button, but a form can still be submitted
    // with the keyboard, so the rule is checked here as well.
    if (!acceptedTerms || !readTerms || !readPrivacy) {
      setMessage({
        type: 'error',
        text: 'Please agree to the safety terms and confirm that you have read the Terms of Service and Privacy Policy.',
      });
      return;
    }

    const form = event.currentTarget;
    const data = new FormData(form);
    const passwordValue = String(data.get('password') ?? '');

    // The server checks this too; saying it here saves a round trip and puts
    // the answer next to the field the player is looking at. The value comes
    // from the form itself so an autofilled password is judged correctly.
    const passwordProblem = describePasswordProblem(passwordValue);
    if (passwordProblem) {
      setMessage({ type: 'error', text: passwordProblem });
      return;
    }

    const payload = {
      username: data.get('username') ?? '',
      email: data.get('email') ?? '',
      password: passwordValue,
      acceptedTerms: data.get('terms') === 'on',
      terms: data.get('terms') === 'on',
      policiesRead: readTerms && readPrivacy,
      rfidUid: rfid.trim(),
    };
    const linkedCard = rfid.trim();

    setSubmitting(true);
    setMessage(EMPTY_MESSAGE);

    try {
      const response = await fetch('/api/register', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const result = await response.json().catch(() => ({}));

      if (response.ok && result.ok) {
        setMessage({
          type: 'success',
          text: linkedCard
            ? `${result.message} Your RFID card is linked to the account.`
            : `${result.message} You can add an RFID card later on your account page.`,
        });
        form.reset();
        setAcceptedTerms(false);
        setReadTerms(false);
        setReadPrivacy(false);
        setShowPassword(false);
        setPassword('');
        setPasswordFocused(false);
        setRfid('');
      } else {
        const errors = Array.isArray(result.errors)
          ? result.errors
          : [result.error ?? 'Registration failed. Please try again.'];
        setMessage({ type: 'error', text: errors.join(' ') });
      }
    } catch {
      setMessage({ type: 'error', text: 'Could not reach the server. Please check your connection and try again.' });
    } finally {
      setSubmitting(false);
    }
  };

  /**
   * "Continue with Google" creates the account (or signs the player in when
   * the email is already registered). The terms box is checked here because
   * the Google button is an iframe and cannot take part in form validation.
   */
  const handleGoogleCredential = useCallback(
    async (credential) => {
      if (!acceptedTerms) {
        setMessage({
          type: 'error',
          text: 'Please agree to the safety terms before continuing with Google.',
        });
        return;
      }

      if (!readTerms || !readPrivacy) {
        setMessage({
          type: 'error',
          text: 'Please read and confirm the Terms of Service and Privacy Policy before continuing with Google.',
        });
        return;
      }

      setGoogleBusy(true);
      setMessage(EMPTY_MESSAGE);

      try {
        const response = await fetch('/api/auth/google', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ credential, acceptedTerms: true, policiesRead: true }),
        });
        const result = await response.json().catch(() => ({}));

        if (!response.ok || !result.ok) {
          setMessage({
            type: 'error',
            text: result.error ?? 'Google sign-in failed. Please try again.',
          });
          return;
        }

        setMessage({
          type: 'success',
          text: `${result.message} You can now continue with Google, or add an RFID card on your account page.`,
        });
        formRef.current?.reset();
        setAcceptedTerms(false);
        setReadTerms(false);
        setReadPrivacy(false);
        setShowPassword(false);
        setPassword('');
        setPasswordFocused(false);
      } catch {
        setMessage({
          type: 'error',
          text: 'Could not reach the server. Please check your connection and try again.',
        });
      } finally {
        setGoogleBusy(false);
      }
    },
    [acceptedTerms, readTerms, readPrivacy],
  );

  return (
    <section id="registration" className="section frame frame-inner">
      <div className="register-page">
        {pageMode && (
          <div className="register-back-mobile">
            <Link
              to="/"
              className="register-back-mobile__link"
              onClick={(event) => {
                event.preventDefault();
                const skeleton = document.getElementById('pageSkeleton');
                if (skeleton) {
                  // reuse the home skeleton view
                  skeleton.classList.add('is-active');
                }
                window.setTimeout(() => {
                  window.location.href = '/';
                }, 300);
              }}
            >
              &larr; BACK TO BAYANSAFE
            </Link>
          </div>
        )}

        {!open && (
          <button type="button" id="openFormBtn" className="btn-yellow main-trigger" onClick={openForm}>
            REGISTER NOW
          </button>
        )}

        <form
          className={`reg-form${open ? '' : ' hidden-form'}${loading ? ' is-loading' : ''}`}
          id="regCardForm"
          onSubmit={handleSubmit}
          ref={formRef}
        >
          {loading && <div className="form-skeleton" ref={overlayRef} aria-hidden="true" />}

          <p className="form-title">CREATE ACCOUNT</p>

          <input type="text" name="username" placeholder="Username" autoComplete="username" required />
          <input type="email" name="email" placeholder="Email Address" autoComplete="email" required />

          {/* Password box with eye toggle */}
          <div className="password-wrapper">
            <input
              type={showPassword ? 'text' : 'password'}
              id="password"
              name="password"
              placeholder="Password"
              autoComplete="new-password"
              minLength={8}
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              onFocus={() => setPasswordFocused(true)}
              onBlur={() => setPasswordFocused(false)}
              aria-describedby="registration-password-rules"
              required
            />
            <button
              type="button"
              className={`toggle-password-eye${showPassword ? ' is-visible' : ''}`}
              data-target="password"
              aria-label={showPassword ? 'Hide password' : 'Show password'}
              onClick={() => setShowPassword((value) => !value)}
            >
              <svg className="icon-eye" viewBox="0 0 24 24" aria-hidden="true">
                <path d="M12 9a3 3 0 0 0-3 3a3 3 0 0 0 3 3a3 3 0 0 0 3-3a3 3 0 0 0-3-3m0 8a5 5 0 0 1-5-5a5 5 0 0 1 5-5a5 5 0 0 1 5 5a5 5 0 0 1-5 5m0-12.5C7 4.5 2.73 7.61 1 12c1.73 4.39 6 7.5 11 7.5s9.27-3.11 11-7.5c-1.73-4.39-6-7.5-11-7.5" />
              </svg>

              <svg className="icon-eye-off" viewBox="0 0 16 16" aria-hidden="true">
                <path d="M8 13c-1.01 0-1.932-.18-2.761-.471l1.712-1.713c.322.12.67.184 1.031.184c1.65 0 3-1.35 3-3c0-.362-.064-.71-.183-1.031l2.285-2.285a11.7 11.7 0 0 1 2.729 2.736a.99.99 0 0 1 0 1.16C15.084 9.62 12.37 13 8 13m1.039-7.807l1.722-1.722A8.3 8.3 0 0 0 8 3C3.63 3 .916 6.38.187 7.42a.99.99 0 0 0 0 1.16c.382.544 1.307 1.73 2.729 2.736l2.26-2.26A3 3 0 0 1 4.982 8c0-1.65 1.35-3 3-3c.372 0 .728.068 1.057.193m-7.185 9.661a.5.5 0 0 1-.708-.708l13-13a.5.5 0 0 1 .708.708zM7.78 9.988A2 2 0 0 0 9.988 7.78zm.44-3.976A2 2 0 0 0 6.012 8.22z" />
              </svg>
            </button>
          </div>

          {/* What the password still needs, updated as the player types */}
          <PasswordChecklist
            password={password}
            id="registration-password-rules"
            visible={passwordFocused || password.length > 0}
          />

          {/* Optional: link the card now instead of doing it on the account page */}
          {open && (
            <RfidField
              value={rfid}
              onChange={setRfid}
              optional
              hint="Tap your card on the reader now, or leave this empty and add it later on your account page."
            />
          )}

          <label className="terms">
            <input
              type="checkbox"
              name="terms"
              required
              checked={acceptedTerms}
              onChange={(event) => {
                const checked = event.target.checked;
                setAcceptedTerms(checked);
                if (!checked) {
                  setReadTerms(false);
                  setReadPrivacy(false);
                }
              }}
            />{' '}
            I agree to the safety terms
          </label>

          {/* The two documents have to be confirmed as read before registering */}
          {acceptedTerms && (
            <div className="policy-consent">
              <p className="policy-consent__note">
                Please read both documents before creating your account:{' '}
                <a href="/terms" target="_blank" rel="noopener noreferrer">
                  Terms of Service
                </a>{' '}
                and{' '}
                <a href="/privacy" target="_blank" rel="noopener noreferrer">
                  Privacy Policy
                </a>
                .
              </p>

              <label className="policy-consent__check">
                <input
                  type="checkbox"
                  checked={readTerms}
                  onChange={(event) => setReadTerms(event.target.checked)}
                />
                I have read the Terms of Service
              </label>

              <label className="policy-consent__check">
                <input
                  type="checkbox"
                  checked={readPrivacy}
                  onChange={(event) => setReadPrivacy(event.target.checked)}
                />
                I have read the Privacy Policy
              </label>
            </div>
          )}

          <p className="google-signin__heading google-signin__heading--start">
            OR CONTINUE WITH GOOGLE
          </p>

          {/* Google sign up: the account is created from the Google profile */}
          <GoogleSignIn
            onCredential={handleGoogleCredential}
            text="signup_with"
            disabled={submitting || googleBusy}
          />

          {message.text && (
            <p className={`form-message is-${message.type}`} role="status" aria-live="polite">
              {message.text}
            </p>
          )}

          <button
            type="submit"
            className="btn-submit"
            disabled={
              submitting || googleBusy || !acceptedTerms || !readTerms || !readPrivacy
            }
          >
            {submitting ? 'SUBMITTING...' : googleBusy ? 'CONNECTING...' : 'SUBMIT'}
          </button>
        </form>
      </div>
    </section>
  );
}
