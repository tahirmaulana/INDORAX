import { useEffect, useRef, useState } from 'react';
import { INDORAXX_CONFIG } from '@indoraxx/shared';

type Direction = 'BUY' | 'SELL';

interface DemoTransaction {
  id: string;
  direction: Direction;
  paid: string;
  received: string;
  createdAt: string;
}

const USDC_SCALE = 10n ** BigInt(INDORAXX_CONFIG.token.decimals);
const INITIAL_DEMO_USDC = 100n * USDC_SCALE;
const RATE = BigInt(INDORAXX_CONFIG.conversion.idrPerUsdc);

function parseIdrInput(value: string): bigint | null {
  if (!/^\d+$/.test(value)) {
    return null;
  }

  const amount = BigInt(value);
  return amount > 0n ? amount : null;
}

function parseUsdcInput(value: string): bigint | null {
  const normalized = value.replace(',', '.');

  if (!/^\d+(?:\.\d{0,6})?$/.test(normalized)) {
    return null;
  }

  const [whole, fraction = ''] = normalized.split('.');
  const amount =
    BigInt(whole) * USDC_SCALE +
    BigInt(fraction.padEnd(INDORAXX_CONFIG.token.decimals, '0') || '0');

  return amount > 0n ? amount : null;
}

function formatIdr(amount: bigint): string {
  return `${amount.toLocaleString('id-ID')} IDR`;
}

function formatUsdc(amountAtomic: bigint): string {
  const whole = (amountAtomic / USDC_SCALE).toLocaleString('id-ID');
  const fraction = (amountAtomic % USDC_SCALE)
    .toString()
    .padStart(INDORAXX_CONFIG.token.decimals, '0')
    .replace(/0+$/, '');

  return `${whole}${fraction ? `,${fraction}` : ''} USDC`;
}

export function FundsPage() {
  const [direction, setDirection] = useState<Direction>('BUY');
  const [amount, setAmount] = useState('');
  const [idrBalance, setIdrBalance] = useState(
    BigInt(INDORAXX_CONFIG.initialBalances.userIdr)
  );
  const [usdcBalance, setUsdcBalance] = useState(INITIAL_DEMO_USDC);
  const [transactions, setTransactions] = useState<DemoTransaction[]>([]);
  const [processing, setProcessing] = useState(false);
  const [message, setMessage] = useState('');
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(
    () => () => {
      if (timer.current) {
        clearTimeout(timer.current);
      }
    },
    []
  );

  const isBuy = direction === 'BUY';
  const parsedAmount = isBuy
    ? parseIdrInput(amount)
    : parseUsdcInput(amount);
  const availableText = isBuy
    ? formatIdr(idrBalance)
    : formatUsdc(usdcBalance);
  const availableBalance = isBuy ? idrBalance : usdcBalance;
  const receivedAmount =
    parsedAmount === null
      ? null
      : isBuy
        ? (parsedAmount * USDC_SCALE) / RATE
        : (parsedAmount * RATE) / USDC_SCALE;
  const hasEnoughBalance =
    parsedAmount !== null && parsedAmount <= availableBalance;
  const canSubmit =
    parsedAmount !== null &&
    receivedAmount !== null &&
    receivedAmount > 0n &&
    hasEnoughBalance &&
    !processing;

  function changeDirection(nextDirection: Direction): void {
    if (processing) {
      return;
    }

    setDirection(nextDirection);
    setAmount('');
    setMessage('');
  }

  function handleSubmit(): void {
    if (!canSubmit || parsedAmount === null || receivedAmount === null) {
      return;
    }

    setProcessing(true);
    setMessage('');
    const paidAmount = parsedAmount;
    const outputAmount = receivedAmount;

    timer.current = setTimeout(() => {
      if (isBuy) {
        setIdrBalance((balance) => balance - paidAmount);
        setUsdcBalance((balance) => balance + outputAmount);
      } else {
        setUsdcBalance((balance) => balance - paidAmount);
        setIdrBalance((balance) => balance + outputAmount);
      }

      const transaction: DemoTransaction = {
        id: `DEMO-${Date.now()}`,
        direction,
        paid: isBuy ? formatIdr(paidAmount) : formatUsdc(paidAmount),
        received: isBuy
          ? formatUsdc(outputAmount)
          : formatIdr(outputAmount),
        createdAt: new Date().toLocaleTimeString()
      };

      setTransactions((current) => [transaction, ...current].slice(0, 5));
      setAmount('');
      setMessage('Simulated conversion completed. No real funds were moved.');
      setProcessing(false);
      timer.current = null;
    }, 650);
  }

  const receiveText =
    receivedAmount === null
      ? '—'
      : isBuy
        ? formatUsdc(receivedAmount)
        : formatIdr(receivedAmount);

  return (
    <section>
      <div className="page-heading">
        <p className="page-kicker">INDORAX</p>
        <h1>Funds</h1>
        <p>Preview buying and selling USDC with fixture IDR.</p>
      </div>

      <article className="conversion-panel">
        <p className="demo-notice" role="note">
          Demo mode: trades are simulated in this browser only. No wallet, API,
          or blockchain transaction is used, and balances reset on reload.
        </p>

        <dl className="funds-balances">
          <div>
            <dt>Demo IDR balance</dt>
            <dd>{formatIdr(idrBalance)}</dd>
          </div>
          <div>
            <dt>Demo USDC balance</dt>
            <dd>{formatUsdc(usdcBalance)}</dd>
          </div>
        </dl>

        <div className="segmented-control">
          <button
            type="button"
            className={isBuy ? 'segment segment-active' : 'segment'}
            disabled={processing}
            onClick={() => changeDirection('BUY')}
          >
            Buy USDC
          </button>
          <button
            type="button"
            className={!isBuy ? 'segment segment-active' : 'segment'}
            disabled={processing}
            onClick={() => changeDirection('SELL')}
          >
            Sell USDC
          </button>
        </div>

        <div className="conversion-direction">
          <strong>{isBuy ? 'IDR to USDC' : 'USDC to IDR'}</strong>
          <span>
            {isBuy
              ? 'Spend your demo IDR balance to receive demo USDC.'
              : 'Spend your demo USDC balance to receive demo IDR.'}
          </span>
        </div>

        <label className="field">
          <span>You pay</span>
          <div className="available-balance">
            <span>Available balance</span>
            <strong>{availableText}</strong>
          </div>
          <div className="amount-input">
            <input
              value={amount}
              inputMode="decimal"
              placeholder="0"
              disabled={processing}
              onChange={(event) => {
                setAmount(event.target.value);
                setMessage('');
              }}
            />
            <strong>{isBuy ? 'IDR' : 'USDC'}</strong>
          </div>
        </label>

        <dl className="quote-summary">
          <div>
            <dt>Rate</dt>
            <dd>
              1 USDC = {RATE.toLocaleString('id-ID')} IDR
            </dd>
          </div>
          <div>
            <dt>Fee</dt>
            <dd>0 (demo)</dd>
          </div>
          <div className="receive-row">
            <dt>You receive</dt>
            <dd>{receiveText}</dd>
          </div>
        </dl>

        {parsedAmount !== null && !hasEnoughBalance && (
          <div className="error-notice" role="alert">
            Insufficient demo {isBuy ? 'IDR' : 'USDC'} balance.
          </div>
        )}
        {amount !== '' && parsedAmount === null && (
          <p className="status-message">
            {isBuy
              ? 'Enter a whole-number IDR amount.'
              : 'Enter a USDC amount with up to 6 decimal places.'}
          </p>
        )}
        {parsedAmount !== null && receivedAmount === 0n && (
          <div className="error-notice" role="alert">
            The amount is below the minimum supported by the displayed rate.
          </div>
        )}
        {message && (
          <p className="status-message" role="status">
            {message}
          </p>
        )}

        <button
          type="button"
          className="primary-button"
          disabled={!canSubmit}
          onClick={handleSubmit}
        >
          {processing
            ? 'Simulating...'
            : isBuy
              ? 'Simulate buy'
              : 'Simulate sell'}
        </button>

        {transactions.length > 0 && (
          <div className="mock-history">
            <h2>Recent demo trades</h2>
            {transactions.map((transaction) => (
              <div className="mock-transaction" key={transaction.id}>
                <div>
                  <strong>
                    {transaction.direction === 'BUY'
                      ? 'Buy USDC'
                      : 'Sell USDC'}
                  </strong>
                  <span>{transaction.createdAt}</span>
                </div>
                <div>
                  <strong>{transaction.received}</strong>
                  <span>Paid {transaction.paid}</span>
                </div>
              </div>
            ))}
          </div>
        )}
      </article>
    </section>
  );
}
