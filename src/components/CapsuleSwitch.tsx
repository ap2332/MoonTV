import React from 'react';

interface CapsuleSwitchProps {
  options: { label: string; value: string }[];
  active: string;
  onChange: (value: string) => void;
  className?: string;
}

const CapsuleSwitch: React.FC<CapsuleSwitchProps> = ({
  options,
  active,
  onChange,
  className,
}) => (
  <div className={`inline-flex max-w-full flex-wrap gap-1 ${className || ''}`}>
    {options.map(({ label, value }) => (
      <button
        key={value}
        type='button'
        aria-pressed={active === value}
        onClick={() => onChange(value)}
        className='border-b-2 border-transparent px-3 py-2 text-sm font-medium text-gray-700 hover:bg-gray-200 aria-pressed:border-blue-700 aria-pressed:text-blue-800 dark:text-gray-300 dark:hover:bg-gray-800 dark:aria-pressed:border-blue-300 dark:aria-pressed:text-blue-200 sm:px-5'
      >
        {label}
      </button>
    ))}
  </div>
);

export default CapsuleSwitch;
