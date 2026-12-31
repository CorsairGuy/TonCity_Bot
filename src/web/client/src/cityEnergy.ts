// Геометрия потоков «Сияющего простора»: источник и кристаллы заданы игрой;
// призмы на карте добавляют разветвления. Координаты здесь локальны для острова.
export type EnergyRun = { x: number; y: number; dx: number; dy: number; length: number; distance: number };
export function energyRuns(splitters: {x:number;y:number}[], plots: Set<string>): EnergyRun[] {
  const dirs = [[1,0],[-1,0],[0,1],[0,-1]];
  const split = new Set(['3,6','7,3','10,5', ...splitters.map(p => `${p.x},${p.y}`)]);
  const visited = new Set<string>();
  const queue = dirs.map((_, direction) => ({x:6,y:6,direction,distance:0}));
  const runs: EnergyRun[] = [];
  for (let i=0; i<queue.length; i++) {
    const {x,y,direction,distance}=queue[i], key=`${x},${y},${direction}`;
    if (visited.has(key)) continue;
    visited.add(key);
    const [dx,dy]=dirs[direction]; let length=0;
    for (let step=1; ; step++) {
      const nx=x+dx*step, ny=y+dy*step;
      if(nx<0 || nx>=13 || ny<0 || ny>=13 || (nx===6 && ny===6)) break;
      if(plots.has(`${nx},${ny}`)) length=step;
      if(split.has(`${nx},${ny}`)) {
        length=step;
        for(let d=0; d<dirs.length; d++) if(d !== (direction^1)) queue.push({x:nx,y:ny,direction:d,distance:distance+step});
        break;
      }
    }
    if(!length && dx===0 && dy===1 && x===6 && y<10.29) length=10.29-y;
    if(length>0) runs.push({x,y,dx,dy,length,distance});
  }
  return runs;
}
