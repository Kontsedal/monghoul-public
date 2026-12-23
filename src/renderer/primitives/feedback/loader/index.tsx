import { useEffect, useState } from 'react';
import './loader.css';
import logoUrl from '../../../../../logo.svg?url';

interface LoaderProps {
  size?: 'small' | 'medium' | 'large';
  fullScreen?: boolean;
  message?: string;
  showLogo?: boolean;
}

export function Loader({
  size = 'medium',
  fullScreen = false,
  message,
  showLogo = false
}: LoaderProps): React.JSX.Element {
  const [mounted, setMounted] = useState(false);

  useEffect(() => {
    setMounted(true);
  }, []);

  const sizeClasses = {
    small: 'loader-small',
    medium: 'loader-medium',
    large: 'loader-large'
  };

  const logoSize = {
    small: 32,
    medium: 48,
    large: 64
  };

  const loaderContent = (
    // The animated bars are `aria-hidden` — they are a picture of waiting, not information —
    // so the container carries the announcement instead.
    <div
      role="status"
      aria-label="Loading"
      className={`loader-container ${mounted ? 'loader-mounted' : ''}`}
    >
      {showLogo && (
        <img
          src={logoUrl}
          alt="Logo"
          className="loader-logo"
          style={{
            width: `${logoSize[size]}px`,
            height: `${logoSize[size]}px`,
            marginBottom: '16px'
          }}
        />
      )}
      <div className={`loader ${sizeClasses[size]}`}>
        <svg
          aria-hidden="true"
          className="loader-svg"
          viewBox="0 0 512 512"
          fill="none"
          xmlns="http://www.w3.org/2000/svg"
        >
          <path
            className="loader-bar loader-bar-1"
            d="M26 46L116 141.5V466H26V46Z"
            fill="currentColor"
          />
          <rect
            className="loader-bar loader-bar-2"
            x="150"
            y="242"
            width="90"
            height="224"
            fill="currentColor"
          />
          <rect
            className="loader-bar loader-bar-3"
            x="274"
            y="195"
            width="90"
            height="271"
            fill="currentColor"
          />
          <path
            className="loader-bar loader-bar-4"
            d="M487 46L398 141.5V466H487V46Z"
            fill="currentColor"
          />
        </svg>
      </div>
      {fullScreen && (
        <div className="loader-progress">
          <div className="loader-progress-bar" />
        </div>
      )}
      {message && <span className="loader-message">{message}</span>}
    </div>
  );

  if (fullScreen) {
    return <div className="loader-fullscreen">{loaderContent}</div>;
  }

  return loaderContent;
}
