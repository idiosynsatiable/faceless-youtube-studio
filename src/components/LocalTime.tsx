'use client';

import { useEffect, useState } from 'react';

export default function LocalTime({ dateTime }: { dateTime: string }) {
  const [label, setLabel] = useState('');
  useEffect(() => {
    setLabel(new Date(dateTime).toLocaleString(undefined, {
      month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short'
    }));
  }, [dateTime]);
  return <time dateTime={dateTime} title={dateTime}>{label || `${dateTime.slice(0, 16).replace('T', ' ')} UTC`}</time>;
}
