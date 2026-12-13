import type { ButtonHTMLAttributes } from 'react';
import { cx } from './cx';

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  /**
   * `secondary` (outlined) is the default. `primary` (filled) is the one action a page or dialog
   * exists for and is always written out. `ghost` is for icon buttons and row actions. `danger`
   * is an outlined destructive confirmation with red text. `alert` (Rotstift) is only for the one
   * urgent action of a revision.
   */
  variant?: 'primary' | 'secondary' | 'ghost' | 'danger' | 'alert';
  size?: 'md' | 'sm' | 'xs';
}

export function Button({
  variant = 'secondary',
  size = 'md',
  type = 'button',
  className,
  ...rest
}: ButtonProps) {
  return (
    <button
      type={type}
      className={cx('btn', `btn-${variant}`, size !== 'md' && `btn-${size}`, className)}
      {...rest}
    />
  );
}
