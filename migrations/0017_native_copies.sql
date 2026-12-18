-- A copy can be a chain's native coin that is another chain's asset: ETH on Arbitrum, Optimism and Base is ether
-- bridged through each rollup's own bridge (Scholar's request, 18 December 2026). Such a copy is stored as 'bridged'
-- and marked here; the API reports its kind as 'native', the protocol's word. (A new column, because SQLite cannot
-- change the kind CHECK without rebuilding a table that copy checks already refer to.)
ALTER TABLE copies ADD COLUMN is_native INTEGER NOT NULL DEFAULT 0 CHECK (is_native IN (0, 1));
