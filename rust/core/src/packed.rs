use flate2::{Decompress, FlushDecompress, Status};

/// Unpacks deflate data (`zlib`: with its header and checksum) of at most `most` bytes; None when it is damaged, cut
/// short or longer.
pub fn unpack(packed: &[u8], zlib: bool, most: usize) -> Option<Vec<u8>> {
    let mut state = Decompress::new(zlib);
    // One byte more, so data that is too long is noticed.
    let mut out = Vec::with_capacity(most + 1);
    loop {
        let (read, made) = (state.total_in(), state.total_out());
        match state.decompress_vec(&packed[read as usize..], &mut out, FlushDecompress::Finish) {
            Ok(Status::StreamEnd) => return (out.len() <= most).then_some(out),
            Ok(_) if state.total_in() > read || state.total_out() > made => {}
            _ => return None,
        }
    }
}
