export type ItemType = 'bottle' | 'mango' | 'pineapple' | 'grape' | 'bomb';

export interface ItemSpawn {
  index: number;
  type: ItemType;
  appear_at_ms: number;
  start_x_percent: number; // 10 to 90, % of screen width
  velocity_x: number; // screen widths per second
  velocity_y: number; // screen heights per second (negative = up)
  peak_height_percent: number; // 30 to 70, % of screen height above the bottom edge
  rotation_speed: number; // degrees per second, signed
}

export interface SliceResult {
  coins_won: number;
  items_sliced: number; // fruits + bottles
  total_items: number; // fruits + bottles launched (bombs are not sliceable targets)
  bombs_hit: number;
}
