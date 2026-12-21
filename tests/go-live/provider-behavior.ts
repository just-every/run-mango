import { EventEmitter, once } from 'node:events';

/** Network edge controls only: no application/store state can be set here. */
export function providerBehavior() {
  const arrivals = new EventEmitter();
  let health=200,marketingDelay=0;
  let transactionalResponse: Promise<void> | undefined;
  let marketingResponse: Promise<void> | undefined;
  const refusals=new Map<string,{status:number;retryAfter?:number;remaining:number}>();
  const requests:Array<{method:string;path:string;at:number}>=[];
  const attempts:Array<{to:string;status:number;at:number}>=[];
  return {requests,attempts,
    healthStatus:()=>health,
    delayMarketingResponses:(milliseconds:number)=>{marketingDelay=milliseconds;},
    nextMarketingRequest: () => once(arrivals, 'marketing', { signal: AbortSignal.timeout(20_000) }),
    holdMarketingResponse() {
      let release!: () => void;
      marketingResponse = new Promise<void>(resolve => { release = resolve; });
      return () => { marketingResponse = undefined; release(); };
    },
    holdTransactionalResponse() {
      const arrived = once(arrivals, 'transactional', { signal: AbortSignal.timeout(20_000) });
      let release!: () => void;
      transactionalResponse = new Promise<void>(resolve => { release = resolve; });
      return { arrived, release() { transactionalResponse = undefined; release(); } };
    },
    async responseDelay(marketing:boolean) {
      if (!marketing) {
        arrivals.emit('transactional');
        return transactionalResponse;
      }
      arrivals.emit('marketing');
      if (marketingResponse) await marketingResponse;
      if (marketingDelay) await new Promise(resolve => setTimeout(resolve,marketingDelay));
    },
    setHealthStatus:(status:number)=>{health=status;},
    refuse:(to:string,status:number,count:number,retryAfter?:number)=>{refusals.set(to,{status,remaining:count,retryAfter});},
    nextRefusal:(to:string)=>{const refusal=refusals.get(to);if(!refusal||refusal.remaining<=0)return;refusal.remaining--;return refusal;},
  };
}
