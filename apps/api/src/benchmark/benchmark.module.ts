import { Module } from '@nestjs/common';
import { BenchmarkController } from './benchmark.controller';
import { SectorMapService } from './sector-map.service';
import { AccountMonitorService } from './account-monitor.service';
import { BenchmarkCandidatesService } from './benchmark-candidates.service';
import { BenchmarkSnapshotService } from './benchmark-snapshot.service';
import { VideoIntelModule } from '../video-intel/video-intel.module';

@Module({
  imports: [VideoIntelModule],
  controllers: [BenchmarkController],
  providers: [SectorMapService, AccountMonitorService, BenchmarkCandidatesService, BenchmarkSnapshotService],
  exports: [SectorMapService, AccountMonitorService, BenchmarkCandidatesService, BenchmarkSnapshotService],
})
export class BenchmarkModule {}
